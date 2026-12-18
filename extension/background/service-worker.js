// Background worker: stores links, fetches each page, extracts category/deadline, syncs to Sheets,
// and posts a daily "closing soon" notification. All writes to storage go through withItems(), which
// serialises them so the side panel, the content script and this worker never clobber each other.
import { analyze, normalizeUrl, hostOf, daysUntil, DEADLINE_CATEGORIES } from '../lib/extract.js';
import { appendRows, getToken, sheetIdFrom } from '../lib/sheets.js';

const DEFAULT_SETTINGS = { sheetId: '', tab: 'Sheet1', sync: false, includeSender: true, notify: true };
const FETCH_TIMEOUT_MS = 12000;
const MAX_BYTES = 600 * 1024;

// Sites that block automated reads or need a login: we don't try, the user opens them manually.
const NO_FETCH = /(^|\.)(instagram\.com|facebook\.com|fb\.com|fb\.me|x\.com|twitter\.com|tiktok\.com|t\.me|wa\.me|whatsapp\.com)$/i;

// ---------- storage ----------

let chain = Promise.resolve();
function withItems(fn) {
  const run = chain.then(async () => {
    const { items = {} } = await chrome.storage.local.get('items');
    const out = await fn(items);
    await chrome.storage.local.set({ items });
    return out;
  });
  chain = run.catch(() => {});
  return run;
}

async function getSettings() {
  const { settings = {} } = await chrome.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...settings };
}

// ---------- ingest ----------

function ingest(incoming) {
  return withItems((items) => {
    const byUrl = new Map(Object.values(items).map((i) => [i.url, i]));
    let added = 0;
    for (const raw of incoming) {
      const url = normalizeUrl(raw.url);
      if (!url || !raw.id) continue;
      const existing = items[raw.id] || byUrl.get(url);
      if (existing) {
        // Same link shared again (or re-seen): remember the extra message, don't duplicate the card.
        existing.msgIds = existing.msgIds || [existing.id];
        if (!existing.msgIds.includes(raw.id)) existing.msgIds.push(raw.id);
        continue;
      }
      const item = {
        id: raw.id,
        msgIds: [raw.id],
        url,
        sender: raw.sender || '',
        group: raw.group || '',
        sharedAt: raw.sharedAt || null,
        previewTitle: raw.previewTitle || '',
        description: raw.description || '',
        title: raw.previewTitle || hostOf(url),
        summary: '',
        category: 'other',
        deadline: null,
        deadlineConfidence: null,
        deadlineSource: '',
        status: 'pending',
        needsCheck: false,
        reason: '',
        edited: {},
        done: false,
        addedAt: Date.now(),
      };
      items[item.id] = item;
      byUrl.set(url, item);
      added++;
    }
    return added;
  });
}

// ---------- page fetching ----------

async function hasPagePermission() {
  return chrome.permissions.contains({ origins: ['https://*/*', 'http://*/*'] });
}

async function readLimited(res) {
  const reader = res.body && res.body.getReader ? res.body.getReader() : null;
  if (!reader) return (await res.text()).slice(0, MAX_BYTES);
  const dec = new TextDecoder('utf-8', { fatal: false });
  let out = '';
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    out += dec.decode(value, { stream: true });
    if (bytes >= MAX_BYTES) {
      reader.cancel().catch(() => {});
      break;
    }
  }
  return out;
}

async function fetchPage(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      credentials: 'omit',
      signal: ctl.signal,
      headers: { Accept: 'text/html,application/xhtml+xml' },
    });
    const finalUrl = res.url || url;
    if (/linkedin\.com\/(authwall|login|uas)/i.test(finalUrl) || res.status === 999) {
      return { error: 'login wall (open manually)', finalUrl };
    }
    if (!res.ok) return { error: `HTTP ${res.status}`, finalUrl };
    const type = res.headers.get('content-type') || '';
    if (!/html|xml|text\/plain/i.test(type)) return { error: `not a web page (${type.split(';')[0] || 'unknown'})`, finalUrl };
    return { html: await readLimited(res), finalUrl };
  } catch (e) {
    return { error: e.name === 'AbortError' ? 'timed out' : 'could not load page' };
  } finally {
    clearTimeout(timer);
  }
}

// ---------- processing queue ----------

let running = false;

async function processQueue() {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const { items = {} } = await chrome.storage.local.get('items');
      const next = Object.values(items).find((i) => i.status === 'pending');
      if (!next) break;
      await processItem(next.id);
      await new Promise((r) => setTimeout(r, 300));
    }
    await syncSheet({ interactive: false }).catch(() => {});
  } finally {
    running = false;
  }
}

async function processItem(id) {
  const { items = {} } = await chrome.storage.local.get('items');
  const item = items[id];
  if (!item) return;

  const now = new Date();
  const host = hostOf(item.url);
  let page = { html: '' };
  let fetchNote = '';
  if (NO_FETCH.test(host)) {
    fetchNote = 'blocked site (open manually)';
  } else if (!(await hasPagePermission())) {
    fetchNote = 'page reading is off (enable it in Settings)';
  } else {
    page = await fetchPage(item.url);
    if (page.error) fetchNote = page.error;
  }

  const a = analyze({
    url: page.finalUrl || item.url,
    previewTitle: item.previewTitle,
    description: item.description,
    html: page.html || '',
    now,
  });

  await withItems((all) => {
    const it = all[id];
    if (!it) return;
    if (!it.edited.title) it.title = a.title || it.title;
    it.summary = a.summary || it.summary;
    if (!it.edited.category) it.category = a.category;
    if (!it.edited.deadline) {
      it.deadline = a.deadline;
      it.deadlineConfidence = a.deadlineConfidence;
      it.deadlineSource = a.deadlineSource;
    }
    if (page.finalUrl) it.finalUrl = page.finalUrl;
    it.fetchedAt = Date.now();
    it.status = 'done';

    // Decide whether a human should double-check this card.
    const wantsDeadline = DEADLINE_CATEGORIES.has(it.category);
    const reasons = [];
    if (fetchNote) reasons.push(fetchNote);
    if (!it.deadline && wantsDeadline) reasons.push('no deadline found');
    if (it.deadline && it.deadlineConfidence === 'low') reasons.push('deadline is a guess');
    it.needsCheck = !it.edited.deadline && reasons.length > 0;
    it.reason = reasons.join('; ');
  });
}

// ---------- Google Sheets ----------

function rowFor(it, settings, now) {
  const left = daysUntil(it.deadline, now);
  return [
    it.deadline || '',
    left == null ? '' : left,
    it.url,
    it.title || '',
    it.category,
    it.group || '',
    settings.includeSender ? it.sender || '' : '',
    it.sharedAt || '',
    it.needsCheck ? 'yes' : '',
    it.summary || '',
    it.deadlineSource || '',
  ];
}

async function syncSheet({ interactive }) {
  const settings = await getSettings();
  const sheetId = sheetIdFrom(settings.sheetId);
  if (!settings.sync || !sheetId) return { skipped: true };
  const { items = {}, synced = {} } = await chrome.storage.local.get(['items', 'synced']);
  const todo = Object.values(items).filter((i) => i.status === 'done' && !synced[i.id]);
  if (!todo.length) return { appended: 0, skipped: 0 };

  const token = await getToken(interactive);
  const now = new Date();
  const res = await appendRows({
    token,
    sheetId,
    tab: settings.tab || 'Sheet1',
    rows: todo.map((i) => rowFor(i, settings, now)),
  });
  for (const i of todo) synced[i.id] = true;
  await chrome.storage.local.set({ synced, lastSync: { at: Date.now(), ...res } });
  return res;
}

// ---------- daily digest ----------

async function digest() {
  const settings = await getSettings();
  if (!settings.notify) return;
  const { items = {} } = await chrome.storage.local.get('items');
  const now = new Date();
  const soon = Object.values(items)
    .filter((i) => !i.done && i.deadline && daysUntil(i.deadline, now) >= 0 && daysUntil(i.deadline, now) <= 7)
    .sort((a, b) => a.deadline.localeCompare(b.deadline));
  if (!soon.length) return;
  const first = soon[0];
  const d = daysUntil(first.deadline, now);
  await chrome.notifications.create('digest', {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icons/icon128.png'),
    title: `${soon.length} deadline${soon.length > 1 ? 's' : ''} in the next 7 days`,
    message: `${d === 0 ? 'Today' : d === 1 ? 'Tomorrow' : `In ${d} days`}: ${first.title}`,
  });
}

function scheduleDigest() {
  const next = new Date();
  next.setHours(9, 0, 0, 0);
  if (next <= new Date()) next.setDate(next.getDate() + 1);
  chrome.alarms.create('digest', { when: next.getTime(), periodInMinutes: 24 * 60 });
  chrome.alarms.create('sync', { periodInMinutes: 30 });
}

// ---------- wiring ----------

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  scheduleDigest();
});
chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  scheduleDigest();
  processQueue();
});
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'digest') digest();
  if (a.name === 'sync') syncSheet({ interactive: false }).catch(() => {});
});

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  const done = (p) =>
    p.then((r) => reply({ ok: true, ...(r && typeof r === 'object' ? r : {}) })).catch((e) => reply({ ok: false, error: e.message }));

  switch (msg && msg.type) {
    case 'links':
      done(ingest(msg.items || []).then((added) => { processQueue(); return { added }; }));
      return true;
    case 'update-item':
      done(withItems((items) => {
        const it = items[msg.id];
        if (!it) return;
        const p = msg.patch || {};
        if ('deadline' in p) {
          it.deadline = p.deadline || null;
          it.deadlineConfidence = p.deadline ? 'manual' : null;
          it.deadlineSource = p.deadline ? 'set by hand' : '';
          it.edited.deadline = true;
          it.needsCheck = false;
          it.reason = '';
        }
        if ('category' in p) {
          it.category = p.category;
          it.edited.category = true;
        }
        if ('done' in p) it.done = !!p.done;
      }));
      return true;
    case 'recheck':
      done(withItems((items) => {
        const it = items[msg.id];
        if (it) it.status = 'pending';
      }).then(() => { processQueue(); }));
      return true;
    case 'recheck-all-needing':
      done(withItems((items) => {
        for (const it of Object.values(items)) if (it.needsCheck && !it.edited.deadline) it.status = 'pending';
      }).then(() => { processQueue(); }));
      return true;
    case 'sync-now':
      done(syncSheet({ interactive: true }));
      return true;
    case 'resync-all':
      done(chrome.storage.local.set({ synced: {} }).then(() => syncSheet({ interactive: true })));
      return true;
    case 'clear':
      done(chrome.storage.local.remove(['items', 'synced', 'lastSync']));
      return true;
    default:
      return false;
  }
});

// Pick up anything left pending when the worker was last stopped.
processQueue();
