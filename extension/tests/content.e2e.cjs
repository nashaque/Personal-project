// End-to-end check of the content script's scan logic against a mock of WhatsApp's Links tab.
// Run: node tests/content.e2e.cjs   (needs Playwright + Chromium, both preinstalled in the cloud env)
const path = require('path');
const assert = require('assert');
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 420, height: 520 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('file://' + path.resolve(__dirname, 'fixtures/links-tab.html'));
  await page.addScriptTag({ path: path.resolve(__dirname, '../content/whatsapp.js') });

  // 1. Only a window of rows is rendered before scanning (proves the fixture is virtualized).
  const before = await page.evaluate(() => __waLinksDigest.harvestRows());
  assert.ok(before.rendered < before.total, `expected virtualization, got ${before.rendered}/${before.total}`);

  // 2. The scan must scroll and harvest every row.
  const out = await page.evaluate(async () => {
    const msgs = [];
    await __waLinksDigest.scan((m) => msgs.push(m), { stepWait: 40 });
    return msgs;
  });
  const items = out.filter((m) => m.type === 'links').flatMap((m) => m.items);
  const progress = out.filter((m) => m.type === 'scan-progress');
  const last = progress[progress.length - 1];

  assert.ok(last.done && !last.error, 'scan finished without error: ' + JSON.stringify(last));
  assert.equal(last.horizon, '2026-09-07', 'reads the end-of-history date');

  const byId = new Map(items.map((i) => [i.id, i]));
  assert.equal(byId.size, items.length, 'no duplicate ids emitted');
  for (let i = 0; i < 30; i++) assert.ok(byId.has('MSG' + i), `message MSG${i} was captured`);
  // kind 2 rows carry two links -> a second item with a #1 suffix
  assert.ok(byId.has('MSG5#1'), 'second link in a message is captured');
  assert.equal(byId.get('MSG5#1').url, 'https://example.org/second-5');

  // 3. Field extraction.
  const a = byId.get('MSG0'); // sender "Alice"
  assert.equal(a.sender, 'Alice');
  assert.equal(a.group, 'Opportunity Hub');
  assert.equal(a.sharedAt, '2026-12-18', 'exact date comes from data-pre-plain-text');
  assert.equal(a.time, '10:25 p.m.');
  assert.equal(a.previewTitle, 'Opportunity 0: Fellowship call');
  assert.match(a.description, /Deadline: 15 January 2027/);
  assert.equal(a.domain, 'example.org');

  const you = byId.get('MSG2'); // header says "You", pre-plain-text has the real name
  assert.equal(you.sender, 'Carol', '"You" is replaced by the real sender name');

  const bare = byId.get('MSG3'); // bare link row: no description, title is the URL
  assert.equal(bare.url.startsWith('https://example.org/opportunity-3'), true);
  assert.equal(bare.description, '');

  // 4. Pure helpers.
  const helpers = await page.evaluate(() => {
    const d = (y, m, day) => new Date(y, m - 1, day);
    const r = __waLinksDigest.resolveDateLabel;
    const now = d(2026, 12, 18); // a Friday
    return {
      today: r('Today', now),
      yesterday: r('Yesterday', now),
      thursday: r('Thursday', now),
      friday: r('Friday', now), // same weekday -> one week back
      iso: r('2026-12-12', now),
      junk: r('whenever', now),
      pre: __waLinksDigest.parsePrePlain('[10:25 p.m., 18/12/2026] Alice: '),
      preUS: __waLinksDigest.parsePrePlain('[3:05 PM, 12/25/2026] Bob: '),
      bad: __waLinksDigest.parsePrePlain('nonsense'),
    };
  });
  assert.equal(helpers.today, '2026-12-18');
  assert.equal(helpers.yesterday, '2026-12-17');
  assert.equal(helpers.thursday, '2026-12-17');
  assert.equal(helpers.friday, '2026-12-11');
  assert.equal(helpers.iso, '2026-12-12');
  assert.equal(helpers.junk, null);
  assert.deepEqual(helpers.pre, { time: '10:25 p.m.', date: '2026-12-18', sender: 'Alice' });
  assert.equal(helpers.preUS.date, '2026-12-25');
  assert.equal(helpers.bad, null);

  assert.deepEqual(errors, [], 'no page errors');
  console.log(`ok: scanned ${last.total} rows, captured ${items.length} links in ${last.steps} scroll steps`);
  await browser.close();
})().catch((e) => {
  console.error('FAILED:', e.message);
  process.exit(1);
});
