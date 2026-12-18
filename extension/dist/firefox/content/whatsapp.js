// Content script for web.whatsapp.com. Read-only: it never sends, edits or clicks anything
// in WhatsApp. It reads links out of (a) the group's "Media, links and docs -> Links" tab and
// (b) the open chat, and hands them to the background worker.
//
// WhatsApp's CSS classes are auto-generated and change often, so everything here keys off
// data-testid attributes and structure. All selectors live in SEL: if WhatsApp changes, fix them there.
(() => {
  'use strict';

  // Firefox exposes the promise-based API as `browser`; Chrome as `chrome`. Undefined outside an extension (tests).
  const ext = globalThis.browser ?? globalThis.chrome;

  const SEL = {
    gallery: '[data-testid="link-gallery"]',
    row: '[data-testid="link-gallery-msg"]',
    convMsg: '[data-testid^="conv-msg-"]',
    portal: '[data-wa-app-portal]',
    previewTitle: '[data-testid="link-preview-title"]',
    description: '[data-testid="link-description"]',
    domain: '[data-testid="url-element"]',
    anchor: 'a[href^="http"]',
    copyable: '.copyable-text[data-pre-plain-text]',
    chatMsg: '[data-testid="msg-container"]',
    chatTitle: '#main header span[title]',
  };
  const END_MARKER = /see messages from before (\d{4}-\d{2}-\d{2})/i;
  const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const txt = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');

  function iso(d) {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  // "Today" / "Yesterday" / "Thursday" / "2026-12-12" -> ISO date (English UI only).
  function resolveDateLabel(label, now = new Date()) {
    if (!label) return null;
    const l = label.trim().toLowerCase();
    if (/^\d{4}-\d{2}-\d{2}$/.test(l)) return l;
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (l === 'today') return iso(day);
    if (l === 'yesterday') {
      day.setDate(day.getDate() - 1);
      return iso(day);
    }
    const wd = WEEKDAYS.indexOf(l);
    if (wd >= 0) {
      for (let back = 1; back <= 7; back++) {
        const d = new Date(day);
        d.setDate(d.getDate() - back);
        if (d.getDay() === wd) return iso(d);
      }
    }
    return null;
  }

  // "[10:25 p.m., 2026-12-18] Alice: " -> { time, date, sender }
  function parsePrePlain(s) {
    const m = /^\[([^,\]]+),\s*([^\]]+)\]\s*(.*?):\s*$/.exec(s || '');
    if (!m) return null;
    let date = null;
    const d = m[2].trim();
    let n;
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) date = d;
    else if ((n = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(d))) {
      let day = +n[1];
      let mon = +n[2];
      if (mon > 12) [day, mon] = [mon, day];
      date = `${n[3]}-${String(mon).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
    return { time: m[1].trim(), date, sender: m[3].trim() };
  }

  function outsidePortal(el, row) {
    const p = el.closest(SEL.portal);
    return !p || !row.contains(p);
  }

  // Everything extracted from one message node (a Links-tab row, or a chat message).
  function readMessage(node) {
    const copyable = node.querySelector(SEL.copyable);
    const pre = parsePrePlain(copyable && copyable.getAttribute('data-pre-plain-text'));
    const urls = [];
    for (const a of node.querySelectorAll(SEL.anchor)) {
      const href = a.getAttribute('href');
      if (href && !urls.includes(href)) urls.push(href);
    }
    return {
      urls,
      pre,
      previewTitle: txt(node.querySelector(SEL.previewTitle)),
      description: txt(node.querySelector(SEL.description + ' span')) || txt(node.querySelector(SEL.description)),
      domain: txt(node.querySelector(SEL.domain)),
      text: txt(copyable),
    };
  }

  function makeItems(msgId, m, extra) {
    return m.urls.map((url, i) => ({
      id: i === 0 ? msgId : `${msgId}#${i}`,
      url,
      sender: extra.sender,
      group: extra.group,
      sharedAt: extra.sharedAt,
      time: m.pre ? m.pre.time : '',
      // Preview text belongs to the first link in a message only.
      previewTitle: i === 0 ? m.previewTitle : '',
      description: i === 0 ? m.description : '',
      domain: i === 0 ? m.domain : '',
      source: extra.source,
    }));
  }

  // One row of the Links tab. Rows that WhatsApp has virtualized (not rendered) yield [].
  function parseRow(row, now = new Date()) {
    const conv = row.querySelector(SEL.convMsg);
    const msgId = conv && (conv.getAttribute('data-id') || conv.getAttribute('data-testid').replace('conv-msg-', ''));
    if (!msgId) return [];
    const m = readMessage(row);
    if (!m.urls.length) return [];

    const spans = Array.from(row.querySelectorAll('span[title]')).filter((s) => outsidePortal(s, row));
    const labelEl = Array.from(row.querySelectorAll('div[dir="auto"]')).find((d) => outsidePortal(d, row));
    let sender = spans.length >= 2 ? spans[0].getAttribute('title') : '';
    const group = spans.length >= 2 ? spans[1].getAttribute('title') : spans.length === 1 ? spans[0].getAttribute('title') : '';
    // The header says "You" for your own messages; the message itself carries your real name.
    if ((!sender || /^you$/i.test(sender)) && m.pre && m.pre.sender) sender = m.pre.sender;
    const sharedAt = (m.pre && m.pre.date) || resolveDateLabel(txt(labelEl), now);
    return makeItems(msgId, m, { sender, group, sharedAt, source: 'links-tab' });
  }

  function harvestRows(now = new Date()) {
    const gal = document.querySelector(SEL.gallery);
    const out = [];
    let total = 0;
    let rendered = 0;
    if (!gal) return { items: out, total, rendered };
    for (const row of gal.querySelectorAll(SEL.row)) {
      total++;
      const items = parseRow(row, now);
      if (items.length) rendered++;
      out.push(...items);
    }
    return { items: out, total, rendered };
  }

  // Messages in the open chat (live capture of new links).
  function harvestChat(now = new Date()) {
    const titleEl = document.querySelector(SEL.chatTitle);
    const group = titleEl ? titleEl.getAttribute('title') || txt(titleEl) : '';
    const out = [];
    for (const node of document.querySelectorAll(SEL.chatMsg)) {
      if (node.closest(SEL.gallery)) continue; // those are handled as Links-tab rows
      const idEl = node.closest('[data-id]');
      const msgId = idEl && idEl.getAttribute('data-id');
      if (!msgId) continue;
      const m = readMessage(node);
      if (!m.urls.length) continue;
      const sharedAt = (m.pre && m.pre.date) || iso(now);
      out.push(...makeItems(msgId, m, { sender: m.pre ? m.pre.sender : '', group, sharedAt, source: 'chat' }));
    }
    return out;
  }

  // ---------- scanning ----------

  function findScroller(el) {
    for (let p = el.parentElement; p; p = p.parentElement) {
      const oy = getComputedStyle(p).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight + 1) return p;
    }
    return el.parentElement;
  }

  function endMarker(gal) {
    const tail = txt(gal.lastElementChild) || gal.textContent.slice(-400);
    const m = END_MARKER.exec(tail);
    return m ? m[1] : null;
  }

  let scanning = false;
  let cancelled = false;
  const seen = new Set();

  function emitNew(items, emit) {
    const fresh = items.filter((it) => !seen.has(it.id));
    fresh.forEach((it) => seen.add(it.id));
    if (fresh.length) emit({ type: 'links', items: fresh });
    return fresh.length;
  }

  /**
   * Scroll the Links tab top-to-bottom (then back up once) so WhatsApp renders every virtualized
   * row, harvesting as we go. `opts` exists so tests can shorten the waits.
   */
  async function scan(emit = send, opts = {}) {
    if (scanning) return;
    const stepWait = opts.stepWait ?? 450;
    const gal = document.querySelector(SEL.gallery);
    if (!gal) {
      emit({
        type: 'scan-progress',
        done: true,
        error: 'Open the group, then Group info → Media, links and docs → Links, and try again.',
      });
      return;
    }
    scanning = true;
    cancelled = false;
    let steps = 0;
    let found = 0;
    const ids = new Set(); // everything this scan has seen, including links auto-captured earlier
    const take = (items) => {
      items.forEach((it) => ids.add(it.id));
      emitNew(items, emit);
      found = ids.size;
    };
    let horizon = null;
    let stats = { total: 0, rendered: 0 };
    const progress = (extra = {}) =>
      emit({ type: 'scan-progress', steps, found, total: stats.total, rendered: stats.rendered, horizon, ...extra });
    try {
      const scroller = findScroller(gal);
      const step = () => Math.max(200, Math.floor(scroller.clientHeight * 0.7));
      scroller.scrollTop = 0;
      await sleep(stepWait);

      for (const dir of [1, -1]) {
        let stale = 0;
        for (let guard = 0; guard < 2000 && !cancelled; guard++) {
          const h = harvestRows();
          stats = { total: h.total, rendered: h.rendered };
          take(h.items);
          horizon = endMarker(gal) || horizon;
          progress();

          const before = scroller.scrollTop;
          scroller.scrollTop = before + dir * step();
          await sleep(stepWait);
          steps++;
          const moved = Math.abs(scroller.scrollTop - before) > 1;
          stale = moved ? 0 : stale + 1;
          if (stale >= 2) break;
          // Loaded-more detection: new rows appear at the bottom as we scroll.
        }
        if (cancelled) break;
      }
      const h = harvestRows();
      stats = { total: h.total, rendered: h.rendered };
      take(h.items);
      horizon = endMarker(gal) || horizon;
      progress({ done: true, cancelled });
    } catch (e) {
      progress({ done: true, error: String((e && e.message) || e) });
    } finally {
      scanning = false;
    }
  }

  // ---------- plumbing ----------

  function send(msg) {
    try {
      if (ext && ext.runtime && ext.runtime.id) {
        ext.runtime.sendMessage(msg).catch(() => {});
      }
    } catch {
      /* extension was reloaded; this content script is stale */
    }
  }

  function autoHarvest() {
    emitNew(harvestRows().items, send);
    emitNew(harvestChat(), send);
  }

  function start() {
    let timer = null;
    new MutationObserver(() => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        if (!scanning) autoHarvest();
      }, 1200);
    }).observe(document.body, { childList: true, subtree: true });

    ext.runtime.onMessage.addListener((msg, _sender, reply) => {
      if (msg && msg.type === 'scan-start') {
        scan(send);
        reply({ ok: true });
      } else if (msg && msg.type === 'scan-cancel') {
        cancelled = true;
        reply({ ok: true });
      } else if (msg && msg.type === 'ping') {
        reply({ ok: true, linksTabOpen: !!document.querySelector(SEL.gallery), scanning });
      }
    });
    autoHarvest();
  }

  // Exposed for tests; harmless in production.
  globalThis.__waLinksDigest = { SEL, parseRow, harvestRows, harvestChat, resolveDateLabel, parsePrePlain, scan };

  if (ext && ext.runtime && ext.runtime.id) start();
})();
