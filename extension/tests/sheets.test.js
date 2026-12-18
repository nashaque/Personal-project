import test from 'node:test';
import assert from 'node:assert/strict';
import { postRows, validateScriptUrl, HEADER } from '../lib/sheets.js';

const GOOD = 'https://script.google.com/macros/s/AKfycbxAbCdEfGhIjKlMnOpQrStUvWxYz0123456789/exec';
const row = (link) => ['2027-01-15', '', link, 'T', 'prize', 'G', 'Alice', '2026-12-18', '', 'S', 'src'];

const reply = (body, status = 200) => async () => ({ ok: status < 400, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });

test('validateScriptUrl accepts real-shaped web-app URLs only', () => {
  assert.equal(validateScriptUrl(GOOD), GOOD);
  assert.equal(validateScriptUrl(`  ${GOOD}  `), GOOD, 'trims whitespace');
  assert.equal(
    validateScriptUrl('https://script.google.com/a/macros/example.org/s/AKfycbxAbCdEfGhIjKlMn/exec'),
    'https://script.google.com/a/macros/example.org/s/AKfycbxAbCdEfGhIjKlMn/exec',
    'Workspace form'
  );
  const bad = [
    '',
    null,
    'not a url',
    GOOD.replace('https', 'http'),
    'https://script.google.com.evil.com/macros/s/AKfycbxAbCdEfGhIjKlMn/exec',
    'https://evil.com/script.google.com/macros/s/AKfycbxAbCdEfGhIjKlMn/exec',
    'https://script.google.com@evil.com/macros/s/AKfycbxAbCdEfGhIjKlMn/exec',
    'https://user:pw@script.google.com/macros/s/AKfycbxAbCdEfGhIjKlMn/exec',
    'https://script.google.com:8443/macros/s/AKfycbxAbCdEfGhIjKlMn/exec',
    'https://script.google.com/macros/s/AKfycbxAbCdEfGhIjKlMn/dev',
    'https://script.google.com/macros/s/AKfycbxAbCdEfGhIjKlMn/exec?x=1',
    'https://script.google.com/macros/s/AKfycbxAbCdEfGhIjKlMn/exec#frag',
    'https://script.google.com/macros/s/short/exec',
    'https://docs.google.com/spreadsheets/d/AKfycbxAbCdEfGhIjKlMnOpQ/edit',
    'javascript:alert(1)',
  ];
  for (const b of bad) assert.equal(validateScriptUrl(b), null, `should reject: ${b}`);
});

test('postRows sends secret, tab and rows as text/plain JSON and returns counts', async () => {
  let seen;
  const f = async (url, init) => {
    seen = { url, init };
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, appended: 2, updated: 1, skipped: 0 }) };
  };
  const r = await postRows({ url: GOOD, secret: 'hunter2', tab: 'Links', rows: [row('https://a.org/1'), row('https://a.org/2')] }, f);
  assert.deepEqual(r, { appended: 2, updated: 1, skipped: 0 });
  assert.equal(seen.url, GOOD);
  assert.equal(seen.init.method, 'POST');
  assert.equal(seen.init.redirect, 'follow');
  assert.equal(seen.init.credentials, 'omit');
  assert.match(seen.init.headers['Content-Type'], /^text\/plain/, 'text/plain avoids a CORS preflight');
  const body = JSON.parse(seen.init.body);
  assert.equal(body.secret, 'hunter2');
  assert.equal(body.tab, 'Links');
  assert.equal(body.rows.length, 2);
  assert.equal(body.rows[0].length, HEADER.length);
});

test('never contacts a non-Apps-Script URL, so the secret cannot leak to another host', async () => {
  let called = false;
  const f = async () => { called = true; return reply({ ok: true })(); };
  await assert.rejects(postRows({ url: 'https://evil.com/exec', secret: 'hunter2', rows: [] }, f), /not an Apps Script/);
  assert.equal(called, false);
});

test('requires a secret', async () => {
  await assert.rejects(postRows({ url: GOOD, secret: '', rows: [] }, reply({ ok: true })), /secret/i);
});

test('errors are readable: wrong secret, login page, garbage, offline', async () => {
  await assert.rejects(postRows({ url: GOOD, secret: 'hunter2', rows: [] }, reply({ ok: false, error: 'Wrong secret' })), /^Error: Wrong secret$/);
  await assert.rejects(
    postRows({ url: GOOD, secret: 'hunter2', rows: [] }, reply('<!DOCTYPE html><html>Sign in</html>')),
    /“Anyone”/
  );
  await assert.rejects(postRows({ url: GOOD, secret: 'hunter2', rows: [] }, reply('oops', 502)), /HTTP 502/);
  await assert.rejects(
    postRows({ url: GOOD, secret: 'hunter2', rows: [] }, async () => { throw new TypeError('fetch failed'); }),
    /Could not reach Google/
  );
});

test('the secret never appears in an error message, even if the script echoes it', async () => {
  const f = reply({ ok: false, error: 'bad request body: {"secret":"hunter2"}' });
  await assert.rejects(postRows({ url: GOOD, secret: 'hunter2', rows: [] }, f), (e) => {
    assert.ok(!e.message.includes('hunter2'), e.message);
    assert.match(e.message, /\*\*\*/);
    return true;
  });
});
