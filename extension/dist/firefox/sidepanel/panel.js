import { CATEGORIES, daysUntil, hostOf, toCsv } from '../lib/extract.js';
import { buildSections, badgeFor, summaryCounts } from '../lib/view.js';
import { validateScriptUrl, HEADER } from '../lib/sheets.js';

// Firefox exposes the promise-based API as `browser`; Chrome as `chrome`.
const ext = globalThis.browser ?? globalThis.chrome;

const $ = (sel) => document.querySelector(sel);
const WA = 'https://web.whatsapp.com/*';

const state = {
  items: {},
  settings: { scriptUrl: '', secret: '', tab: 'Links', sync: false, includeSender: true, notify: true },
  filters: { cat: 'all', q: '' },
  lastSync: null,
};

// ---------- tiny DOM helper (text only; page content is untrusted) ----------

function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null) n.append(kid);
  return n;
}

const safeHref = (u) => (/^https?:\/\//i.test(u) ? u : '#');
const msg = (m) => ext.runtime.sendMessage(m);
const update = (id, patch) => msg({ type: 'update-item', id, patch });

// ---------- rendering ----------

function renderChips() {
  const box = $('#chips');
  box.replaceChildren();
  const counts = {};
  for (const it of Object.values(state.items)) counts[it.category] = (counts[it.category] || 0) + 1;
  const mk = (key, label) =>
    el('button', {
      class: 'chip',
      type: 'button',
      'aria-pressed': String(state.filters.cat === key),
      text: key === 'all' ? label : `${label} ${counts[key] || 0}`,
      onclick: () => {
        state.filters.cat = key;
        render();
      },
    });
  box.append(mk('all', 'All'));
  for (const [key, label] of Object.entries(CATEGORIES)) box.append(mk(key, label));
}

function card(it, now) {
  const badge = badgeFor(it, now);
  const host = hostOf(it.url);
  const shared = [it.sender && state.settings.includeSender ? `by ${it.sender}` : '', it.sharedAt ? `on ${it.sharedAt}` : '']
    .filter(Boolean)
    .join(' ');

  const dateInput = el('input', {
    type: 'date',
    value: it.deadline || '',
    'aria-label': `Deadline for ${it.title}`,
    onchange: (e) => update(it.id, { deadline: e.target.value }),
  });
  const catSelect = el(
    'select',
    { 'aria-label': `Category for ${it.title}`, onchange: (e) => update(it.id, { category: e.target.value }) },
    Object.entries(CATEGORIES).map(([k, v]) => el('option', { value: k, text: v, selected: k === it.category }))
  );

  return el(
    'article',
    { class: `card${it.done ? ' done' : ''}` },
    el(
      'div',
      { class: 'card-top' },
      el(
        'div',
        {},
        el('a', { class: 'card-title', href: safeHref(it.url), target: '_blank', rel: 'noopener noreferrer', text: it.title || host }),
        el('div', { class: 'host', text: [host, shared].filter(Boolean).join(' · ') })
      ),
      el('span', { class: `badge ${badge.kind}`, text: badge.text })
    ),
    it.summary ? el('p', { class: 'summary', text: it.summary }) : null,
    el('div', { class: 'meta' }, el('label', {}, 'Deadline', dateInput), el('label', {}, 'Category', catSelect)),
    it.deadlineSource ? el('div', { class: 'src', text: `Found: “${it.deadlineSource}” (${it.deadlineConfidence})` }) : null,
    it.needsCheck && it.reason ? el('div', { class: 'warn', text: `Check: ${it.reason}` }) : null,
    el(
      'div',
      { class: 'card-actions' },
      el('button', { type: 'button', text: it.done ? 'Undo done' : 'Mark done', onclick: () => update(it.id, { done: !it.done }) }),
      el('button', {
        type: 'button',
        text: 'Re-read page',
        onclick: () => msg({ type: 'recheck', id: it.id }),
      })
    )
  );
}

function render() {
  const now = new Date();
  const c = summaryCounts(state.items, now);
  $('#counts').textContent = c.total
    ? `${c.total} links · ${c.closing} closing soon${c.pending ? ` · reading ${c.pending}…` : ''}`
    : '';
  renderChips();

  const main = $('#list');
  main.replaceChildren();
  const sections = buildSections(state.items, state.filters, now);
  if (!sections.length) {
    main.append(
      el('div', { class: 'empty' },
        el('p', { text: c.total ? 'Nothing matches your filter.' : 'No links yet.' }),
        c.total ? null : el('p', { text: 'Open your WhatsApp group in WhatsApp Web, go to Group info → Media, links and docs → Links, then press “Scan Links tab”.' })
      )
    );
    return;
  }
  for (const s of sections) {
    const cards = s.items.map((it) => card(it, now));
    if (s.collapsed) {
      main.append(el('details', { class: 'group' }, el('summary', { text: `${s.title} (${s.items.length})` }), cards));
    } else {
      main.append(el('h2', { text: `${s.title} (${s.items.length})` }), ...cards);
    }
  }
}

function renderSettings() {
  const s = state.settings;
  $('#s-url').value = s.scriptUrl || '';
  $('#s-secret').value = s.secret || '';
  $('#s-tab').value = s.tab || 'Links';
  $('#s-sync').checked = !!s.sync;
  $('#s-sender').checked = !!s.includeSender;
  $('#s-notify').checked = !!s.notify;
  const ls = state.lastSync;
  $('#s-sync-state').textContent = ls
    ? `Last sync ${new Date(ls.at).toLocaleString()}: ${ls.appended} added, ${ls.updated || 0} updated.`
    : 'Not synced yet.';
  ext.permissions
    .contains({ origins: ['https://*/*', 'http://*/*'] })
    .then((ok) => {
      $('#s-perm-state').textContent = ok
        ? 'Reading link pages is on: deadlines are pulled from each page.'
        : 'Reading link pages is off: only WhatsApp’s preview text is used, so many deadlines will be missing.';
      $('#s-perm').hidden = ok;
    });
}

// ---------- scanning ----------

function setStatus(text, isError = false) {
  const s = $('#scan-status');
  s.textContent = text;
  s.classList.toggle('error', isError);
}

async function whatsappTab() {
  const tabs = await ext.tabs.query({ url: WA });
  return tabs.find((t) => t.active) || tabs[0] || null;
}

$('#scan').addEventListener('click', async () => {
  const tab = await whatsappTab();
  if (!tab) return setStatus('Open WhatsApp Web (web.whatsapp.com) first.', true);
  try {
    setStatus('Starting…');
    await ext.tabs.sendMessage(tab.id, { type: 'scan-start' });
    $('#scan').disabled = true;
    $('#stop').hidden = false;
  } catch {
    setStatus('Can’t reach the WhatsApp tab. Reload it once and try again.', true);
  }
});

$('#stop').addEventListener('click', async () => {
  const tab = await whatsappTab();
  if (tab) ext.tabs.sendMessage(tab.id, { type: 'scan-cancel' }).catch(() => {});
});

ext.runtime.onMessage.addListener((m) => {
  if (!m || m.type !== 'scan-progress') return;
  if (m.error) {
    setStatus(m.error, true);
  } else if (m.done) {
    setStatus(
      `${m.cancelled ? 'Stopped' : 'Done'}: ${m.found} links captured from ${m.rendered}/${m.total} rows.` +
        (m.horizon ? ` WhatsApp only has history back to ${m.horizon}.` : '')
    );
  } else {
    setStatus(`Scanning… ${m.found} links so far (${m.rendered}/${m.total} rows read)`);
  }
  if (m.done) {
    $('#scan').disabled = false;
    $('#stop').hidden = true;
  }
});

// ---------- export / sync ----------

$('#export').addEventListener('click', () => {
  const now = new Date();
  const rows = [HEADER];
  const items = Object.values(state.items).sort((a, b) => (a.deadline || '9999').localeCompare(b.deadline || '9999'));
  for (const it of items) {
    const left = daysUntil(it.deadline, now);
    rows.push([
      it.deadline || '',
      left == null ? '' : left,
      it.url,
      it.title,
      CATEGORIES[it.category] || it.category,
      it.group,
      state.settings.includeSender ? it.sender : '',
      it.sharedAt || '',
      it.needsCheck ? 'yes' : '',
      it.summary,
      it.deadlineSource,
    ]);
  }
  const blob = new Blob(['\ufeff' + toCsv(rows)], { type: 'text/csv;charset=utf-8' });
  const a = el('a', { href: URL.createObjectURL(blob), download: `links-digest-${new Date().toISOString().slice(0, 10)}.csv` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

const syncSummary = (r) =>
  r.appended || r.updated ? `Sheet updated: ${r.appended} added, ${r.updated} updated.` : 'Sheet is already up to date.';

$('#push').addEventListener('click', async () => {
  if (!validateScriptUrl(state.settings.scriptUrl) || !state.settings.secret) {
    $('#settings').open = true;
    return setStatus('Add the Apps Script URL and secret in Settings first (see the README).', true);
  }
  setStatus('Sending to your Sheet…');
  const r = await msg({ type: 'sync-now' });
  setStatus(r.ok ? syncSummary(r) : `Sync failed: ${r.error}`, !r.ok);
});

// ---------- settings ----------

function readSettingsForm() {
  const url = $('#s-url').value.trim();
  const clean = url ? validateScriptUrl(url) : '';
  return {
    error: url && !clean ? 'That is not an Apps Script web-app URL: it should start with https://script.google.com/macros/s/ and end in /exec.' : '',
    settings: {
      scriptUrl: clean || '',
      secret: $('#s-secret').value,
      tab: $('#s-tab').value.trim() || 'Links',
      sync: $('#s-sync').checked,
      includeSender: $('#s-sender').checked,
      notify: $('#s-notify').checked,
    },
  };
}

$('#s-save').addEventListener('click', async () => {
  const { error, settings } = readSettingsForm();
  if (error) return setStatus(error, true);
  await ext.storage.local.set({ settings });
  setStatus('Settings saved.');
});

$('#s-test').addEventListener('click', async () => {
  const { error, settings } = readSettingsForm();
  if (error) return setStatus(error, true);
  await ext.storage.local.set({ settings });
  setStatus('Testing…');
  const r = await msg({ type: 'test-sync' });
  setStatus(r.ok ? 'Connected. The script accepted the secret and the Sheet is ready.' : `Test failed: ${r.error}`, !r.ok);
});

$('#s-perm').addEventListener('click', async () => {
  const ok = await ext.permissions.request({ origins: ['https://*/*', 'http://*/*'] });
  renderSettings();
  if (ok) msg({ type: 'recheck-all-needing' });
});
$('#s-recheck').addEventListener('click', () => msg({ type: 'recheck-all-needing' }));
$('#s-resync').addEventListener('click', async () => {
  setStatus('Re-pushing…');
  const r = await msg({ type: 'resync-all' });
  setStatus(r.ok ? syncSummary(r) : `Sync failed: ${r.error}`, !r.ok);
});
$('#s-clear').addEventListener('click', async () => {
  if (confirm('Delete every collected link from this browser? The Google Sheet is not touched.')) {
    await msg({ type: 'clear' });
  }
});

$('#search').addEventListener('input', (e) => {
  state.filters.q = e.target.value;
  render();
});

// ---------- boot ----------

async function load() {
  const d = await ext.storage.local.get(['items', 'settings', 'lastSync']);
  state.items = d.items || {};
  state.settings = { ...state.settings, ...(d.settings || {}) };
  state.lastSync = d.lastSync || null;
  render();
  renderSettings();
}

ext.storage.onChanged.addListener((ch, area) => {
  if (area !== 'local') return;
  if (ch.items) state.items = ch.items.newValue || {};
  if (ch.settings) state.settings = { ...state.settings, ...(ch.settings.newValue || {}) };
  if (ch.lastSync) state.lastSync = ch.lastSync.newValue || null;
  render();
  if (ch.settings || ch.lastSync) renderSettings();
});

load();
