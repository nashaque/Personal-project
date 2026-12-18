import test from 'node:test';
import assert from 'node:assert/strict';
import { appendRows, sheetIdFrom, HEADER } from '../lib/sheets.js';

// A fake Sheets API that records every request.
function fakeApi({ header = null, linkColumn = [] } = {}) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ method: init.method || 'GET', path: decodeURIComponent(u.pathname), query: u.searchParams, body: init.body ? JSON.parse(init.body) : null, auth: init.headers.Authorization });
    const p = decodeURIComponent(u.pathname);
    const json = (o) => ({ ok: true, status: 200, json: async () => o });
    if (p.endsWith("!A1:K1") && !init.method) return json(header ? { values: [header] } : {});
    if (p.endsWith("!A1:K1")) return json({});
    if (p.endsWith('!C:C')) return json({ values: linkColumn.map((l) => [l]) });
    if (p.includes(':append')) return json({});
    throw new Error('unexpected ' + p);
  };
  return calls;
}

const row = (url) => ['2027-01-15', 28, url, 'T', 'prize', 'G', 'Alice', '2026-12-18', '', 'S', 'src'];

test('sheetIdFrom accepts URLs and bare ids', () => {
  const id = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
  assert.equal(sheetIdFrom(`https://docs.google.com/spreadsheets/d/${id}/edit#gid=0`), id);
  assert.equal(sheetIdFrom(id), id);
  assert.equal(sheetIdFrom('hello'), '');
  assert.equal(sheetIdFrom(''), '');
});

test('empty sheet: writes header first, then appends rows RAW', async () => {
  const calls = fakeApi();
  const r = await appendRows({ token: 'tok', sheetId: 'SID', tab: 'Sheet1', rows: [row('https://a.org/1'), row('https://a.org/2')] });
  assert.deepEqual(r, { appended: 2, skipped: 0 });
  const put = calls.find((c) => c.method === 'PUT');
  assert.deepEqual(put.body.values, [HEADER]);
  assert.equal(put.query.get('valueInputOption'), 'RAW');
  const post = calls.find((c) => c.method === 'POST');
  assert.equal(post.query.get('valueInputOption'), 'RAW', 'never USER_ENTERED: titles like =IMPORTXML() must stay text');
  assert.equal(post.query.get('insertDataOption'), 'INSERT_ROWS');
  assert.equal(post.body.values.length, 2);
  assert.ok(calls.every((c) => c.auth === 'Bearer tok'));
});

test('existing header is not rewritten; links already in the sheet are skipped', async () => {
  const calls = fakeApi({ header: HEADER, linkColumn: ['Link', 'https://a.org/1'] });
  const r = await appendRows({ token: 't', sheetId: 'SID', tab: 'Sheet1', rows: [row('https://a.org/1'), row('https://a.org/2')] });
  assert.deepEqual(r, { appended: 1, skipped: 1 });
  assert.equal(calls.filter((c) => c.method === 'PUT').length, 0);
  assert.deepEqual(calls.find((c) => c.method === 'POST').body.values.map((v) => v[2]), ['https://a.org/2']);
});

test('nothing new -> no append request', async () => {
  const calls = fakeApi({ header: HEADER, linkColumn: ['https://a.org/1'] });
  const r = await appendRows({ token: 't', sheetId: 'SID', tab: 'Sheet1', rows: [row('https://a.org/1')] });
  assert.deepEqual(r, { appended: 0, skipped: 1 });
  assert.equal(calls.filter((c) => c.method === 'POST').length, 0);
});

test('tab names with quotes are escaped; API errors surface a readable message', async () => {
  const calls = fakeApi({ header: HEADER });
  await appendRows({ token: 't', sheetId: 'SID', tab: "Bob's links", rows: [row('https://a.org/9')] });
  assert.ok(calls[0].path.includes("'Bob''s links'!A1:K1"));

  globalThis.fetch = async () => ({ ok: false, status: 403, json: async () => ({ error: { message: 'The caller does not have permission' } }) });
  await assert.rejects(appendRows({ token: 't', sheetId: 'SID', tab: 'Sheet1', rows: [] }), /403: The caller does not have permission/);
});
