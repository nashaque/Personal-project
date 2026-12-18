# WhatsApp Links Digest

A Chrome extension that turns your WhatsApp group's shared links (scholarships, fellowships, prizes, jobs, tools, news) into a deadline-sorted snapshot, and can sync it to a shared Google Sheet.

- Reads **Group info → Media, links and docs → Links** in WhatsApp Web, so it sees every link anyone shared, not just what is on screen in the chat.
- Visits each link (optional permission), pulls the title, category and **deadline** with plain rules. No AI, no external service.
- Side panel groups links into *Closing within 7 days*, *Upcoming*, *Needs a deadline check*, *No deadline expected*, *Expired*, *Done*.
- Edit any deadline or category by hand; your edits are never overwritten.
- Export CSV, send it to a Google Sheet, and get a 9am notification when something closes within a week.
- Read-only on WhatsApp: it never sends, clicks, or changes anything there.

## Install (about 2 minutes)

1. Chrome → `chrome://extensions` → turn on **Developer mode** → **Load unpacked** → choose this `extension/` folder.
2. Pin the extension and click its icon to open the side panel.
3. Open your group in <https://web.whatsapp.com>, then **Group info → Media, links and docs → Links**.
4. In the side panel press **Scan Links tab**. It scrolls the list for you and reports how far back WhatsApp's history goes.
5. Open **Settings → Allow reading link pages**. Without this the extension only sees WhatsApp's preview text, and most deadlines will be missing.

New links are picked up automatically while WhatsApp Web is open.

## Send the list to a Google Sheet (about 5 minutes, no Google Cloud)

The extension sends rows to a small script that lives inside **your** Sheet. You set it up once; everyone else just opens the Sheet.

1. **Create a Google Sheet** (any name). Leave it empty.
2. In the Sheet: **Extensions → Apps Script**. Delete the sample code, paste in the whole of [`apps-script/Code.gs`](apps-script/Code.gs), and click **Save**.
3. **Set a secret.** Click the ⚙ **Project Settings** (left bar) → scroll to **Script properties** → **Add script property**: name `SECRET`, value a long random string (a password-manager password works). Save.
4. **Deploy.** Top right **Deploy → New deployment** → gear icon → **Web app**. Set **Execute as: Me** and **Who has access: Anyone**. Click **Deploy**, approve the permission prompt (Google warns the app is unverified: it's your own script, choose *Advanced → Go to … (unsafe)*), then **copy the Web app URL** (ends in `/exec`).
5. **In the extension**: open the side panel → **Settings**. Paste the URL and the same secret, then press **Test connection**. You should see *Connected*. The tab `Links` and its header row now exist in your Sheet.
6. Press **Save**, then **Push to Sheet**. Tick *Send new and changed links automatically* if you want it to keep itself up to date (every 30 minutes while the browser is open).
7. **Share the Sheet** with your group as **Viewer** (Share button, top right).

How it behaves:
- One row per link. Sending the same link again **updates** its row, so a deadline you correct in the panel reaches the Sheet on the next push.
- **Days left** is a live formula the script writes, so it stays correct every day. Sort or filter the Sheet by the *Deadline* column (Data → Create a filter).
- Everything else is stored as plain text, so a page title like `=IMPORTXML(…)` can never run as a formula.
- If you ever edit `Code.gs`, redeploy with **Deploy → Manage deployments → ✏ → Version: New version**, otherwise the old code keeps running.

Keep the URL and the secret private: together they allow adding rows to your Sheet. To revoke access, change the `SECRET` script property (or delete the deployment).

Troubleshooting: *"Google returned a web page"* means the deployment's access isn't **Anyone**; *"Wrong secret"* means the two secrets differ (watch for trailing spaces); *"not an Apps Script web-app URL"* means you pasted the Sheet's address instead of the Web app URL.

## What it can't do (known limits)

- **Instagram, Facebook, X, TikTok, and LinkedIn post links** block automated reads. They're listed with a "check" flag and whatever WhatsApp's preview showed; open them manually.
- **Deadlines come from text rules.** They're right when a page says "Deadline: 15 January 2027" and wrong or missing on pages that bury it in an image or PDF. Every deadline shows the sentence it was taken from and its confidence (`high` / `medium` / `low`). Check low-confidence ones.
- Numeric dates like `05/03/2027` are read **day-first** unless one number is above 12.
- WhatsApp only keeps history for its own window (the scan tells you the earliest date). Older links aren't visible to any browser tool.
- Date labels like "Yesterday" / "Thursday" are English-only. Exact dates are used whenever WhatsApp provides them, which is almost always.
- **WhatsApp changes its page markup.** Every selector is in one `SEL` object at the top of `content/whatsapp.js`; if scanning stops finding links after a WhatsApp update, that is the place to fix.
- Sender names are stored in your browser and, if you leave "Include who shared each link" on, in the Sheet (and so visible to anyone you share it with). Turn it off in Settings if you'd rather not.

## Development

```bash
cd extension
npm test                         # 38 unit tests: extraction, view logic, Sheet client, and Code.gs run in a fake Sheet
node tests/content.e2e.cjs       # scan logic against a mock virtualized Links tab
node tests/extension.e2e.cjs     # whole extension in Chromium: scan → fetch → panel → edit → CSV → Sheet sync
```

The end-to-end tests need Playwright with Chromium (preinstalled in the cloud environment).

### What has and hasn't been verified

Verified by the tests above: extraction rules, scanning a virtualized list, the content → worker → storage → panel pipeline, page fetching, editing, filtering, CSV export, the sync client (URL safety, secret handling, change detection), and `Code.gs` itself (auth, upsert, formula safety, locking) executed against a fake spreadsheet.

**Not verified** (no access from the build environment): the real WhatsApp Web (selectors were built from HTML you pasted, not a live session), a real deployed Apps Script (Google's actual redirect and the deploy screens), Chrome's side-panel chrome and permission prompts, and desktop notifications. The first **Test connection** against your deployment is the check that closes the Sheet gap.
