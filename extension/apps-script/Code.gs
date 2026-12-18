/**
 * WhatsApp Links Digest: Google Sheet receiver.
 *
 * Paste this whole file into your Sheet (Extensions -> Apps Script), add a Script property named
 * SECRET (Project Settings -> Script properties), then Deploy -> New deployment -> Web app:
 *   Execute as: Me      Who has access: Anyone
 * Copy the /exec URL into the extension's Settings together with the same secret.
 *
 * Safety: every cell is stored as plain text, so a page title like =IMPORTXML(...) can never run as a
 * formula. The only formula is the "Days left" column, which this script writes itself.
 */

var HEADER = [
  'Deadline', 'Days left', 'Link', 'Title', 'Category', 'Group',
  'Shared by', 'Shared on', 'Needs check', 'Summary', 'Deadline source'
];
var LINK_COL = 3;      // column C: the key used to avoid duplicates
var DAYS_COL = 2;      // column B: formula written by this script
var MAX_ROWS = 200;    // per request
var MAX_CELL = 2000;   // characters

function doGet() {
  // Connectivity check only. Returns no sheet data and needs no secret.
  return json_({ ok: true, service: 'WhatsApp Links Digest' });
}

function doPost(e) {
  var lock = null;
  try {
    var body;
    try {
      body = JSON.parse((e && e.postData && e.postData.contents) || '');
    } catch (err) {
      return json_({ ok: false, error: 'Bad request' });
    }

    var secret = PropertiesService.getScriptProperties().getProperty('SECRET');
    if (!secret) return json_({ ok: false, error: 'Script property SECRET is not set' });
    if (!body || body.secret !== secret) return json_({ ok: false, error: 'Wrong secret' });

    var rows = Array.isArray(body.rows) ? body.rows : [];
    if (rows.length > MAX_ROWS) return json_({ ok: false, error: 'Too many rows in one request' });

    lock = LockService.getScriptLock();
    lock.waitLock(20000);

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var tab = String(body.tab || 'Links').slice(0, 100);
    var sheet = ss.getSheetByName(tab) || ss.insertSheet(tab);
    ensureHeader_(sheet);
    if (!rows.length) return json_({ ok: true, appended: 0, updated: 0, skipped: 0 });

    // Existing links -> row number.
    var last = sheet.getLastRow();
    var index = {};
    if (last > 1) {
      var links = sheet.getRange(2, LINK_COL, last - 1, 1).getValues();
      for (var i = 0; i < links.length; i++) index[String(links[i][0])] = i + 2;
    }

    var fresh = [];
    var seenNow = {};   // links already handled in this request
    var updated = 0;
    var skipped = 0;
    for (var j = 0; j < rows.length; j++) {
      var row = clean_(rows[j]);
      if (!row || !/^https?:\/\//i.test(row[LINK_COL - 1])) { skipped++; continue; }
      var link = row[LINK_COL - 1];
      if (seenNow[link]) { skipped++; continue; } // same link twice in one request: keep the first
      seenNow[link] = true;
      var at = index[link];
      if (at) {
        writeRows_(sheet, at, [row]);
        updated++;
      } else {
        fresh.push(row);
      }
    }
    if (fresh.length) writeRows_(sheet, sheet.getLastRow() + 1, fresh);
    return json_({ ok: true, appended: fresh.length, updated: updated, skipped: skipped });
  } catch (err) {
    return json_({ ok: false, error: 'Script error: ' + (err && err.message ? err.message : err) });
  } finally {
    if (lock) lock.releaseLock();
  }
}

function ensureHeader_(sheet) {
  if (sheet.getLastRow() > 0) return;
  var r = sheet.getRange(1, 1, 1, HEADER.length);
  r.setNumberFormat('@');
  r.setValues([HEADER]);
  r.setFontWeight('bold');
  sheet.setFrozenRows(1);
}

// Returns an array of HEADER.length strings, or null if the row is malformed.
function clean_(row) {
  if (!Array.isArray(row) || row.length !== HEADER.length) return null;
  var out = [];
  for (var i = 0; i < row.length; i++) {
    var v = row[i] === null || row[i] === undefined ? '' : String(row[i]);
    out.push(v.length > MAX_CELL ? v.slice(0, MAX_CELL) : v);
  }
  return out;
}

// Writes rows starting at startRow as text, then puts the "Days left" formula in column B.
function writeRows_(sheet, startRow, rows) {
  var n = rows.length;
  var block = sheet.getRange(startRow, 1, n, HEADER.length);
  block.setNumberFormat('@');
  block.setValues(rows.map(function (r) {
    var copy = r.slice();
    copy[DAYS_COL - 1] = '';
    return copy;
  }));
  var days = sheet.getRange(startRow, DAYS_COL, n, 1);
  days.setNumberFormat('0');
  var formulas = [];
  for (var i = 0; i < n; i++) {
    var rn = startRow + i;
    formulas.push(['=IF(A' + rn + '="","",DATEVALUE(A' + rn + ')-TODAY())']);
  }
  days.setFormulas(formulas);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
