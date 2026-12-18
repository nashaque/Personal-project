// Full-pipeline test: loads the unpacked extension in Chromium, serves the mock Links tab at
// https://web.whatsapp.com (via request interception, no real WhatsApp), mocks the link pages, then
// drives the side panel: scan -> fetch pages -> extract -> render -> edit -> export.
// Run: node tests/extension.e2e.cjs
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { chromium } = require('playwright');

const SRC = path.resolve(__dirname, '..');
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const inDays = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
};

(async () => {
  // Copy the extension and widen host access for the test (the real one asks the user at runtime).
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wald-'));
  const ext = path.join(tmp, 'ext');
  fs.cpSync(SRC, ext, { recursive: true, filter: (p) => !p.includes('node_modules') && !p.includes(`${path.sep}tests`) });
  const mf = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
  // The real extension asks for this at runtime (Settings -> Allow reading link pages).
  mf.host_permissions.push('https://*/*', 'http://*/*');
  fs.writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify(mf, null, 2));

  const ctx = await chromium.launchPersistentContext(path.join(tmp, 'profile'), {
    channel: 'chromium', // full Chromium in new-headless mode; the default headless shell can't load extensions
    headless: true,
    args: [ `--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  });

  const fixture = fs.readFileSync(path.join(SRC, 'tests/fixtures/links-tab.html'), 'utf8');
  await ctx.route('https://web.whatsapp.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: fixture }));
  const fetched = [];
  await ctx.route('https://example.org/**', (r) => {
    const u = new URL(r.request().url());
    fetched.push(u.pathname);
    if (u.pathname === '/opportunity-1') {
      return r.fulfill({
        status: 200,
        contentType: 'text/html',
        body: `<title>Quick Fellowship</title><meta name="description" content="Fully funded fellowship"><p>Applications close on ${inDays(3)}.</p>`,
      });
    }
    if (u.pathname === '/opportunity-2') return r.fulfill({ status: 404, body: 'nope' });
    return r.fulfill({
      status: 200,
      contentType: 'text/html',
      body: `<title>Page ${u.pathname}</title><p>A scholarship for students. Deadline: ${inDays(40)}.</p>`,
    });
  });

  // Mock of the user's Apps Script web app: records every POST, answers like Code.gs would.
  const SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbxTestTestTestTestTest123456/exec';
  const posts = [];
  const known = new Set();
  await ctx.route('https://script.google.com/**', (r) => {
    const body = JSON.parse(r.request().postData() || '{}');
    posts.push(body);
    if (body.secret !== 'test-secret') return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'Wrong secret' }) });
    let appended = 0;
    let updated = 0;
    for (const row of body.rows) (known.has(row[2]) ? updated++ : (known.add(row[2]), appended++));
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, appended, updated, skipped: 0 }) });
  });

  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });
  const extId = new URL(sw.url()).host;

  const wa = await ctx.newPage();
  await wa.goto('https://web.whatsapp.com/');
  await wa.waitForSelector('[data-testid="link-gallery-msg"]');

  const panel = await ctx.newPage();
  await panel.goto(`chrome-extension://${extId}/sidepanel/index.html`);
  // The content script auto-captures whatever rows WhatsApp has already rendered (no click needed)...
  await panel.waitForFunction(() => /\d+ links/.test(document.querySelector('#counts').textContent));
  const early = Number((await panel.locator('#counts').innerText()).match(/(\d+) links/)[1]);
  assert.ok(early > 0 && early < 34, `auto-capture got a partial set before scanning: ${early}`);

  // Scan from the panel button (it messages the WhatsApp tab's content script).
  await wa.bringToFront();
  await panel.bringToFront();
  await panel.click('#scan');
  await panel.waitForFunction(() => /^Done:/.test(document.querySelector('#scan-status').textContent), null, { timeout: 60000 });
  const status = await panel.locator('#scan-status').innerText();
  assert.match(status, /34 links captured/, status);
  assert.match(status, /2026-09-07/, 'shows how far back WhatsApp history goes');

  // Wait until every link has been read (no "reading N…" left).
  await panel.waitForFunction(
    () => /34 links/.test(document.querySelector('#counts').textContent) && !/reading/.test(document.querySelector('#counts').textContent),
    null,
    { timeout: 60000 }
  );
  assert.ok(fetched.length > 0, 'link pages were fetched');

  const headings = (await panel.locator('#list h2').allTextContents()).map((s) => s.replace(/\s*\(\d+\)$/, ''));
  assert.ok(headings.includes('Closing within 7 days'), 'page deadline 3 days out lands in "closing soon": ' + headings);
  assert.ok(headings.includes('Upcoming deadlines'), headings.join('|'));

  // The page with the near deadline is first, titled from the page, with a days-left badge.
  const first = panel.locator('article.card').first();
  assert.match(await first.innerText(), /Quick Fellowship/);
  assert.match(await first.locator('.badge').innerText(), /3 days left/);
  assert.match(await first.locator('.src').innerText(), /Applications close on/);

  // The 404 page should be flagged for a manual look and carry a reason.
  const flagged = panel.locator('article.card', { hasText: 'HTTP 404' });
  assert.ok((await flagged.count()) >= 1, 'a failed page is flagged for checking');

  // Edit a deadline by hand: the card moves and loses its warning.
  const target = panel.locator('article.card', { hasText: 'HTTP 404' }).first();
  const title = (await target.locator('.card-title').innerText()).trim();
  await target.locator('input[type=date]').fill('2031-05-06');
  await panel.waitForFunction((t) => [...document.querySelectorAll('article.card')].some((c) => c.innerText.includes(t) && /2031|days left/.test(c.querySelector('.badge').innerText)), title);
  const moved = panel.locator('article.card', { hasText: title }).first();
  assert.doesNotMatch(await moved.innerText(), /Check:/);

  // Mark done -> collapses into "Done / dismissed".
  await moved.getByRole('button', { name: 'Mark done' }).click();
  await panel.waitForFunction(() => document.querySelector('details.group summary')?.textContent.includes('Done'));

  // Category chip filter.
  await panel.getByRole('button', { name: /^Fellowship/ }).click();
  const filtered = await panel.locator('article.card').count();
  assert.ok(filtered < 34);

  // CSV export has a header row and one line per link.
  await panel.getByRole('button', { name: /^All/ }).click();
  const [dl] = await Promise.all([panel.waitForEvent('download'), panel.click('#export')]);
  const csv = fs.readFileSync(await dl.path(), 'utf8').replace(/^\ufeff/, '');
  const lines = csv.trim().split('\r\n');
  assert.equal(lines[0], 'Deadline,Days left,Link,Title,Category,Group,Shared by,Shared on,Needs check,Summary,Deadline source');
  assert.equal(lines.length, 35);

  // ---- Google Sheet sync (Apps Script) ----
  // Not configured yet: Push explains what to do instead of failing silently.
  await panel.click('#push');
  await panel.waitForFunction(() => /Add the Apps Script URL/.test(document.querySelector('#scan-status').textContent));
  assert.equal(posts.length, 0, 'nothing is sent before it is configured');

  // A wrong secret is reported clearly and nothing is marked as synced.
  await panel.evaluate(() => { document.querySelector('#settings').open = true; }); // Push already opened it
  await panel.fill('#s-url', SCRIPT_URL);
  await panel.fill('#s-secret', 'wrong');
  await panel.click('#s-test');
  await panel.waitForFunction(() => /Test failed: Wrong secret/.test(document.querySelector('#scan-status').textContent));
  await panel.click('#push');
  await panel.waitForFunction(() => /Sync failed: Wrong secret/.test(document.querySelector('#scan-status').textContent));

  // A look-alike host is refused in the form, and never contacted.
  const before = posts.length;
  await panel.fill('#s-url', 'https://script.google.com.evil.com/macros/s/AKfycbxTestTestTestTestTest123456/exec');
  await panel.click('#s-save');
  await panel.waitForFunction(() => /not an Apps Script web-app URL/.test(document.querySelector('#scan-status').textContent));
  assert.equal(posts.length, before);

  // Correct settings: test, then push everything.
  await panel.fill('#s-url', SCRIPT_URL);
  await panel.fill('#s-secret', 'test-secret');
  await panel.click('#s-test');
  await panel.waitForFunction(() => /^Connected/.test(document.querySelector('#scan-status').textContent));
  assert.equal(posts[posts.length - 1].rows.length, 0, 'test connection sends no rows');

  const start = posts.length;
  await panel.click('#push');
  await panel.waitForFunction(() => /^Sheet updated: 34 added, 0 updated/.test(document.querySelector('#scan-status').textContent));
  assert.equal(posts.length - start, 1, 'all 34 links fit in one request');
  const full = posts[posts.length - 1];
  assert.equal(full.secret, 'test-secret');
  assert.equal(full.rows.length, 34);
  assert.ok(full.rows.every((r) => r.length === 11), 'rows match the 11-column header');
  assert.ok(full.rows.every((r) => r[1] === ''), '"Days left" is left to the Sheet formula');
  assert.ok(full.rows.some((r) => r[0] && r[3] === 'Quick Fellowship'), 'extracted title and deadline are sent');

  // Nothing changed -> pushing again sends nothing.
  await panel.click('#push');
  await panel.waitForFunction(() => /already up to date/.test(document.querySelector('#scan-status').textContent));
  assert.equal(posts.length - start, 1, 'unchanged links are not re-sent');

  // Edit one deadline in the panel -> only that link is re-sent, as an update.
  await panel.locator('article.card:visible').first().locator('input[type=date]').fill('2030-01-01');
  await panel.waitForFunction(() => document.querySelector('article.card .src')?.textContent.includes('set by hand') || true);
  await panel.waitForTimeout(400);
  await panel.click('#push');
  await panel.waitForFunction(() => /^Sheet updated: 0 added, 1 updated/.test(document.querySelector('#scan-status').textContent));
  const resent = posts[posts.length - 1];
  assert.equal(resent.rows.length, 1);
  assert.equal(resent.rows[0][0], '2030-01-01');
  assert.equal(resent.rows[0][10], 'set by hand');

  // Storage state survives a panel reload (the worker owns the data).
  await panel.reload();
  await panel.waitForFunction(() => /34 links/.test(document.querySelector('#counts').textContent));

  console.log(`ok: extension pipeline + sheet sync (${posts.length} script calls; 34 links, ${fetched.length} page fetches, headings: ${headings.join(' / ')})`);
  await ctx.close();
  fs.rmSync(tmp, { recursive: true, force: true });
})().catch((e) => {
  console.error('FAILED:', e.stack || e.message);
  process.exit(1);
});
