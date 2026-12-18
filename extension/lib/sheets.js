// Google Sheets sync. Uses chrome.identity (OAuth client configured in manifest.json).
// Values are written RAW, never USER_ENTERED, so a page title like "=IMPORTXML(...)" cannot run as a formula.

const API = 'https://sheets.googleapis.com/v4/spreadsheets';
export const HEADER = [
  'Deadline',
  'Days left',
  'Link',
  'Title',
  'Category',
  'Group',
  'Shared by',
  'Shared on',
  'Needs check',
  'Summary',
  'Deadline source',
];

export function sheetIdFrom(input) {
  const s = String(input || '').trim();
  const m = /\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/.exec(s);
  if (m) return m[1];
  return /^[a-zA-Z0-9_-]{20,}$/.test(s) ? s : '';
}

export function getToken(interactive) {
  return new Promise((resolve, reject) => {
    chrome.identity.getAuthToken({ interactive }, (res) => {
      const err = chrome.runtime.lastError;
      if (err) return reject(new Error(err.message));
      // Newer Chrome returns { token }, older returns the string.
      const token = typeof res === 'string' ? res : res && res.token;
      token ? resolve(token) : reject(new Error('No token returned'));
    });
  });
}

async function call(token, url, init = {}) {
  const res = await fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  if (!res.ok) {
    let detail = '';
    try {
      detail = (await res.json()).error?.message || '';
    } catch {
      /* not json */
    }
    const e = new Error(`Sheets API ${res.status}${detail ? ': ' + detail : ''}`);
    e.status = res.status;
    throw e;
  }
  return res.json();
}

const range = (tab, a1) => encodeURIComponent(`'${tab.replace(/'/g, "''")}'!${a1}`);

/**
 * Append rows (arrays matching HEADER) that are not already in the sheet (matched on the Link column).
 * Returns { appended, skipped }.
 */
export async function appendRows({ token, sheetId, tab, rows }) {
  const base = `${API}/${sheetId}/values`;
  const head = await call(token, `${base}/${range(tab, 'A1:K1')}`);
  if (!head.values || !head.values.length) {
    await call(token, `${base}/${range(tab, 'A1:K1')}?valueInputOption=RAW`, {
      method: 'PUT',
      body: JSON.stringify({ values: [HEADER] }),
    });
  }
  const col = await call(token, `${base}/${range(tab, 'C:C')}`);
  const existing = new Set((col.values || []).map((r) => r[0]));
  const fresh = rows.filter((r) => !existing.has(r[2]));
  if (fresh.length) {
    await call(token, `${base}/${range(tab, 'A1')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
      method: 'POST',
      body: JSON.stringify({ values: fresh }),
    });
  }
  return { appended: fresh.length, skipped: rows.length - fresh.length };
}
