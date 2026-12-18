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
  delete mf.oauth2;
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

  // Storage state survives a panel reload (the worker owns the data).
  await panel.reload();
  await panel.waitForFunction(() => /34 links/.test(document.querySelector('#counts').textContent));

  console.log(`ok: extension pipeline (34 links, ${fetched.length} page fetches, headings: ${headings.join(' / ')})`);
  await ctx.close();
  fs.rmSync(tmp, { recursive: true, force: true });
})().catch((e) => {
  console.error('FAILED:', e.stack || e.message);
  process.exit(1);
});
