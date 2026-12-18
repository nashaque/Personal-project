# WhatsApp Links Digest

A Chrome extension that turns your WhatsApp group's shared links (scholarships, fellowships, prizes, jobs, tools, news) into a deadline-sorted snapshot, and can sync it to a shared Google Sheet.

- Reads **Group info → Media, links and docs → Links** in WhatsApp Web, so it sees every link anyone shared, not just what is on screen in the chat.
- Visits each link (optional permission), pulls the title, category and **deadline** with plain rules. No AI, no external service.
- Side panel groups links into *Closing within 7 days*, *Upcoming*, *Needs a deadline check*, *No deadline expected*, *Expired*, *Done*.
- Edit any deadline or category by hand; your edits are never overwritten.
- Export CSV, push to a Google Sheet, and get a 9am notification when something closes within a week.
- Read-only on WhatsApp: it never sends, clicks, or changes anything there.

## Install (about 2 minutes)

1. Chrome → `chrome://extensions` → turn on **Developer mode** → **Load unpacked** → choose this `extension/` folder.
2. Pin the extension and click its icon to open the side panel.
3. Open your group in <https://web.whatsapp.com>, then **Group info → Media, links and docs → Links**.
4. In the side panel press **Scan Links tab**. It scrolls the list for you and reports how far back WhatsApp's history goes.
5. Open **Settings → Allow reading link pages**. Without this the extension only sees WhatsApp's preview text, and most deadlines will be missing.

New links are picked up automatically while WhatsApp Web is open.

## Share one list with the group (Google Sheet)

The extension appends rows to a Sheet you own. This needs a one-time Google Cloud setup because Chrome extensions must identify themselves to Google:

1. Create a Google Sheet and copy its URL.
2. In [Google Cloud Console](https://console.cloud.google.com/): create a project → enable the **Google Sheets API** → *OAuth consent screen* (External, Testing) → add yourself and any other collaborators as **test users**.
3. *Credentials → Create credentials → OAuth client ID → Application type: Chrome Extension*. For **Item ID** use the extension ID shown on `chrome://extensions`.
4. Paste the resulting client ID into `manifest.json` (`oauth2.client_id`), then reload the extension.
5. In Settings paste the Sheet URL, tick **Sync new links**, Save, then **Push to Sheet** once (Google asks you to approve).

**One extension ID for everyone.** An unpacked extension's ID depends on its folder path, so each person would get a different ID. To pin it, generate a key once and put its public half in `manifest.json` as `"key"`:

```bash
openssl genrsa 2048 | openssl pkcs8 -topk8 -nocrypt -out key.pem
openssl rsa -in key.pem -pubout -outform DER | openssl base64 -A   # paste this as "key"
```

Keep `key.pem` private and out of git.

Rows are written as plain text (never as formulas), de-duplicated by link. Sync only **appends**: if you later fix a deadline in the panel, the Sheet row is not updated. Edit that cell in the Sheet too.

## What it can't do (known limits)

- **Instagram, Facebook, X, TikTok, and LinkedIn post links** block automated reads. They're listed with a "check" flag and whatever WhatsApp's preview showed; open them manually.
- **Deadlines come from text rules.** They're right when a page says "Deadline: 15 January 2027" and wrong or missing on pages that bury it in an image or PDF. Every deadline shows the sentence it was taken from and its confidence (`high` / `medium` / `low`). Check low-confidence ones.
- Numeric dates like `05/03/2027` are read **day-first** unless one number is above 12.
- WhatsApp only keeps history for its own window (the scan tells you the earliest date). Older links aren't visible to any browser tool.
- Date labels like "Yesterday" / "Thursday" are English-only. Exact dates are used whenever WhatsApp provides them, which is almost always.
- **WhatsApp changes its page markup.** Every selector is in one `SEL` object at the top of `content/whatsapp.js`; if scanning stops finding links after a WhatsApp update, that is the place to fix.
- Sender names are stored in your browser and, if you leave "Include who shared each link" on, in the Sheet. Turn it off in Settings if you'd rather not.

## Development

```bash
cd extension
npm test                         # 26 unit tests: extraction, view logic, Sheets requests
node tests/content.e2e.cjs       # scan logic against a mock virtualized Links tab
node tests/extension.e2e.cjs     # whole extension in Chromium: scan → fetch → panel → edit → CSV
```

The end-to-end tests need Playwright with Chromium (preinstalled in the cloud environment).

### What has and hasn't been verified

Verified by the tests above: extraction rules, scanning a virtualized list, the content → worker → storage → panel pipeline, page fetching, editing, filtering, CSV export, and the Sheets request logic against a fake API.

**Not verified** (no access from the build environment): the real WhatsApp Web (selectors were built from HTML you pasted, not a live session), the real Google OAuth + Sheets round trip, Chrome's side-panel chrome and permission prompts, and desktop notifications.
