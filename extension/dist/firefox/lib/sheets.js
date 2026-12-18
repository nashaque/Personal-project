// Google Sheet sync via the user's own Apps Script web app (see apps-script/Code.gs).
// No Google sign-in or Cloud project: the extension POSTs rows plus a shared secret to the URL
// the user pasted in Settings.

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

const ID = '[A-Za-z0-9_-]{10,}';
const PATHS = [
  new RegExp(`^/macros/s/${ID}/exec$`),
  // Google Workspace deployments: /a/macros/<domain>/s/<id>/exec
  new RegExp(`^/a/macros/[A-Za-z0-9.-]+/s/${ID}/exec$`),
];

/**
 * Returns the cleaned URL if (and only if) it is an Apps Script web-app address, else null.
 * Strict on purpose: the secret is sent here, so it must never go to some other host.
 */
export function validateScriptUrl(input) {
  let u;
  try {
    u = new URL(String(input || '').trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.hostname !== 'script.google.com' || u.port) return null;
  if (u.username || u.password || u.search || u.hash) return null;
  return PATHS.some((re) => re.test(u.pathname)) ? u.origin + u.pathname : null;
}

function scrub(text, secret) {
  return secret ? String(text).split(secret).join('***') : String(text);
}

/**
 * POST rows to the web app. Resolves { appended, updated, skipped }; rejects with a readable message
 * (never containing the secret). `rows: []` is a connection test.
 */
export async function postRows({ url, secret, tab = 'Links', rows }, fetchImpl = globalThis.fetch) {
  const clean = validateScriptUrl(url);
  if (!clean) throw new Error('That is not an Apps Script web-app URL (it should start with https://script.google.com/macros/s/ and end in /exec).');
  if (!secret) throw new Error('Add the secret you set in the script.');

  let res;
  try {
    res = await fetchImpl(clean, {
      method: 'POST',
      redirect: 'follow', // Apps Script answers via a redirect to script.googleusercontent.com
      credentials: 'omit',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // avoids a CORS preflight
      body: JSON.stringify({ secret, tab, rows }),
    });
  } catch {
    throw new Error('Could not reach Google. Check your connection.');
  }

  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    if (/<html|<!doctype/i.test(text)) {
      throw new Error(
        'Google returned a web page instead of data. Re-deploy the script as a Web app with “Who has access” set to “Anyone”, and use the /exec URL.'
      );
    }
    throw new Error(`Unexpected reply from the script (HTTP ${res.status}).`);
  }
  if (!data || data.ok !== true) throw new Error(scrub((data && data.error) || 'The script reported an error.', secret));
  return { appended: data.appended || 0, updated: data.updated || 0, skipped: data.skipped || 0 };
}
