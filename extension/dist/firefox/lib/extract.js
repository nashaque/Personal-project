// Pure extraction helpers: no DOM, no chrome.* APIs, so they run in the service
// worker, the side panel and Node tests alike.

export const CATEGORIES = {
  scholarship: 'Scholarship',
  fellowship: 'Fellowship',
  prize: 'Pitch / Prize / Grant',
  job: 'Job',
  tool: 'Tool',
  news: 'News',
  other: 'Other',
};

// Only these categories are expected to carry a deadline.
export const DEADLINE_CATEGORIES = new Set(['scholarship', 'fellowship', 'prize', 'job']);

const MS_DAY = 86400000;

// ---------- URLs ----------

export function normalizeUrl(raw) {
  try {
    const u = new URL(String(raw).trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    u.hash = '';
    const drop = [];
    for (const k of u.searchParams.keys()) {
      if (/^(utm_|fbclid$|gclid$|igshid$|igsh$|cnvx$|mc_cid$|mc_eid$|ref$|ref_src$)/i.test(k)) drop.push(k);
    }
    drop.forEach((k) => u.searchParams.delete(k));
    let s = u.toString();
    if (s.endsWith('/') && u.pathname !== '/') s = s.slice(0, -1);
    return s;
  } catch {
    return null;
  }
}

export function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

// ---------- Dates ----------

const MONTH_NAMES =
  'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec';
const MONTHS = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

function monthIndex(name) {
  return MONTHS[name.slice(0, 3).toLowerCase()];
}

export function isoDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function startOfDay(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

// Whole days from `now` (local) to an ISO date; negative if in the past.
export function daysUntil(iso, now = new Date()) {
  if (!iso) return null;
  const [y, m, d] = iso.split('-').map(Number);
  const target = new Date(y, m - 1, d);
  return Math.round((target - startOfDay(now)) / MS_DAY);
}

function buildDate(y, m, d) {
  if (m < 0 || m > 11 || d < 1 || d > 31) return null;
  const dt = new Date(y, m, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m || dt.getDate() !== d) return null;
  return dt;
}

// A date written without a year: use this year unless it is long past, then next year.
function inferYear(m, d, now) {
  const today = startOfDay(now);
  let dt = buildDate(today.getFullYear(), m, d);
  if (dt && today - dt > 30 * MS_DAY) dt = buildDate(today.getFullYear() + 1, m, d);
  return dt;
}

function findDateMentions(text, now, dayFirst) {
  const out = [];
  const push = (index, end, dt) => {
    if (dt) out.push({ index, end, date: dt });
  };
  const yr = (s) => (s.length === 2 ? 2000 + Number(s) : Number(s));

  // 15 Jan 2027, 15th of January, 15 Jan
  const p1 = new RegExp(
    `\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_NAMES})\\b\\.?(?:,?\\s+(\\d{4}))?`,
    'gi'
  );
  // Jan 15, 2027 / January 15th / Jan 15
  const p2 = new RegExp(
    `\\b(${MONTH_NAMES})\\b\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?`,
    'gi'
  );
  // 2027-01-15
  const p3 = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
  // 15/01/2027, 15.01.27, 1-15-2027
  const p4 = /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b/g;

  let m;
  while ((m = p1.exec(text))) {
    const mon = monthIndex(m[2]);
    const dt = m[3] ? buildDate(Number(m[3]), mon, Number(m[1])) : inferYear(mon, Number(m[1]), now);
    push(m.index, m.index + m[0].length, dt);
  }
  while ((m = p2.exec(text))) {
    const mon = monthIndex(m[1]);
    const dt = m[3] ? buildDate(Number(m[3]), mon, Number(m[2])) : inferYear(mon, Number(m[2]), now);
    push(m.index, m.index + m[0].length, dt);
  }
  while ((m = p3.exec(text))) {
    push(m.index, m.index + m[0].length, buildDate(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  }
  while ((m = p4.exec(text))) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    let day = a;
    let mon = b;
    if (a <= 12 && b > 12) {
      day = b;
      mon = a;
    } else if (a > 12) {
      day = a;
      mon = b;
    } else if (!dayFirst) {
      day = b;
      mon = a;
    }
    push(m.index, m.index + m[0].length, buildDate(yr(m[3]), mon - 1, day));
  }
  return out;
}

const HIGH_CUE =
  /(deadline|last\s+date|closing\s+date|closes?|closing|due|apply\s+(?:by|before|until|till)|submit\w*\s+(?:by|before)|register\w*\s+(?:by|before)|applications?\s+(?:are\s+)?(?:open\s+)?(?:until|till)|expires?|valid\s+(?:until|through))\b[^.\n]{0,28}$/i;
const MEDIUM_CUE = /\b(until|till|before|by|ends?|ending|open\s+until)\b[^.\n]{0,12}$/i;
const IGNORE_CUE =
  /\b(opens?|opening|starts?|starting|begins?|launch\w*|published|posted|updated|copyright|©|since|founded|established|announced?|results?|notification|interviews?|webinar|event|held|session|workshop)\b[^.\n]{0,22}$/i;
const HIGH_AFTER = /^\s*[\])]?\s*[-–—(]?\s*(deadline|last\s+date|closing)/i;

const TIER_NAME = { 3: 'high', 2: 'medium', 1: 'low' };

/**
 * Find the most likely application deadline in free text.
 * Returns { date: 'YYYY-MM-DD', snippet, confidence } or null.
 */
export function findDeadline(text, now = new Date(), { dayFirst = true } = {}) {
  if (!text) return null;
  const mentions = findDateMentions(text, now, dayFirst);
  const today = startOfDay(now);
  const scored = [];
  for (const mt of mentions) {
    const before = text.slice(Math.max(0, mt.index - 50), mt.index);
    const after = text.slice(mt.end, mt.end + 30);
    let tier;
    if (HIGH_AFTER.test(after) || HIGH_CUE.test(before)) tier = 3;
    else if (IGNORE_CUE.test(before)) tier = 0;
    else if (MEDIUM_CUE.test(before)) tier = 2;
    else tier = 1;
    if (tier === 0) continue;
    // Far-future dates with no cue are almost never deadlines.
    if (tier === 1 && mt.date - today > 400 * MS_DAY) continue;
    scored.push({ ...mt, tier });
  }
  if (!scored.length) return null;
  const best = Math.max(...scored.map((s) => s.tier));
  const pool = scored.filter((s) => s.tier === best);
  const upcoming = pool.filter((s) => s.date >= today).sort((a, b) => a.date - b.date);
  const pick = upcoming[0] || pool.sort((a, b) => b.date - a.date)[0];
  const snippet = text
    .slice(Math.max(0, pick.index - 45), Math.min(text.length, pick.end + 25))
    .replace(/\s+/g, ' ')
    .trim();
  return { date: isoDate(pick.date), snippet, confidence: TIER_NAME[pick.tier] };
}

// ---------- Categories ----------

const RULES = [
  ['scholarship', /\b(scholarships?|stipends?|tuition\s+(?:waiver|fee)s?|financial\s+aid|bursar(?:y|ies))\b/gi, 3],
  ['fellowship', /\b(fellowships?|fellows?)\b/gi, 3],
  [
    'prize',
    /\b(pitch|pitching|prizes?|competitions?|hackathons?|challenges?|grants?|awards?|call\s+for\s+(?:proposals|applications|entries|ideas)|accelerators?|incubators?|seed\s+fund(?:ing)?)\b/gi,
    2,
  ],
  [
    'job',
    /\b(jobs?|hiring|vacanc(?:y|ies)|careers?|internships?|we\s+are\s+looking\s+for|open\s+positions?|recruit\w*|full[- ]time|part[- ]time)\b/gi,
    2,
  ],
  ['tool', /\b(tools?|apps?|software|platform|templates?|open[- ]source|extension|library|dashboard|generator|resources?)\b/gi, 1],
  ['news', /\b(news|reports?|announces?|announced|launch(?:es|ed)?|opinion|articles?|blog|press\s+release|analysis)\b/gi, 1],
];

const DOMAIN_HINTS = [
  [/(^|\.)linkedin\.com\/jobs|lever\.co|greenhouse\.io|workable\.com|ashbyhq\.com|smartrecruiters\.com|indeed\.com|glassdoor\.com/i, 'job', 5],
  [/devpost\.com|hackerearth\.com|mlh\.io|challenge\.gov/i, 'prize', 4],
  [/scholars4dev|scholarshipportal|scholarship|opportunitydesk|scholarships\.com/i, 'scholarship', 4],
  [/fellowship/i, 'fellowship', 3],
  [/bbc\.|reuters\.com|theguardian\.com|nytimes\.com|techcrunch\.com|economist\.com|bloomberg\.com|aljazeera\.com/i, 'news', 3],
  [/github\.com|producthunt\.com|chrome\.google\.com\/webstore/i, 'tool', 3],
];

export function categorize({ title = '', description = '', text = '', url = '' } = {}) {
  const scores = {};
  const bump = (cat, n) => {
    scores[cat] = (scores[cat] || 0) + n;
  };
  const count = (re, s) => {
    const m = s.match(re);
    return m ? Math.min(m.length, 3) : 0;
  };
  for (const [cat, re, weight] of RULES) {
    bump(cat, count(re, title) * weight * 2);
    bump(cat, count(re, description) * weight);
    bump(cat, count(re, text.slice(0, 4000)) * weight * 0.4);
  }
  const target = url + ' ';
  for (const [re, cat, n] of DOMAIN_HINTS) if (re.test(target)) bump(cat, n);

  const order = ['scholarship', 'fellowship', 'prize', 'job', 'tool', 'news'];
  let best = 'other';
  let bestScore = 2;
  for (const cat of order) {
    if ((scores[cat] || 0) > bestScore) {
      best = cat;
      bestScore = scores[cat];
    }
  }
  return best;
}

// ---------- HTML ----------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”' };

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try {
        return String.fromCodePoint(code);
      } catch {
        return ' ';
      }
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function clean(s) {
  return decodeEntities(s).replace(/\s+/g, ' ').trim();
}

function parseAttrs(tag) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let m;
  while ((m = re.exec(tag))) attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  return attrs;
}

function walkJsonLd(node, out) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) return node.forEach((n) => walkJsonLd(n, out));
  for (const [k, v] of Object.entries(node)) {
    if (/^(validThrough|applicationDeadline|deadline)$/i.test(k) && typeof v === 'string') out.push({ key: k, value: v });
    else if (typeof v === 'object') walkJsonLd(v, out);
  }
}

export function parseHtml(html) {
  const head = html.slice(0, 200000);
  const meta = {};
  for (const tag of head.match(/<meta\b[^>]*>/gi) || []) {
    const a = parseAttrs(tag);
    const key = (a.property || a.name || '').toLowerCase();
    if (key && a.content && !(key in meta)) meta[key] = clean(a.content);
  }
  const t = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = clean(meta['og:title'] || meta['twitter:title'] || (t ? t[1] : ''));
  const description = clean(meta['og:description'] || meta.description || meta['twitter:description'] || '');

  const structured = [];
  const ld = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = ld.exec(html))) {
    try {
      walkJsonLd(JSON.parse(m[1]), structured);
    } catch {
      /* ignore malformed JSON-LD */
    }
  }

  const body = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|head)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  const text = clean(body);
  return { title, description, text, structured };
}

function looksLikeUrlOrHost(s) {
  return !s || /^https?:\/\//i.test(s) || /^[\w.-]+\.[a-z]{2,}$/i.test(s.trim());
}

function trim(s, n) {
  if (!s) return '';
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
}

/**
 * Combine what WhatsApp showed in its preview with (optionally) the fetched page.
 * Returns { title, summary, category, deadline, deadlineConfidence, deadlineSource }.
 */
export function analyze({ url = '', previewTitle = '', description = '', html = '', now = new Date() } = {}) {
  const page = html ? parseHtml(html) : { title: '', description: '', text: '', structured: [] };
  const title = !looksLikeUrlOrHost(page.title)
    ? page.title
    : !looksLikeUrlOrHost(previewTitle)
      ? previewTitle
      : hostOf(url);
  const desc = page.description || (looksLikeUrlOrHost(description) ? '' : description);
  const body = page.text.slice(0, 30000);
  const summary = trim(desc || body.slice(0, 220), 240);
  const category = categorize({ title, description: desc, text: body, url });

  let found = null;
  for (const s of page.structured) {
    const d = String(s.value).match(/(\d{4})-(\d{2})-(\d{2})/);
    if (d) {
      found = { date: `${d[1]}-${d[2]}-${d[3]}`, snippet: `structured data: ${s.key}`, confidence: 'high' };
      break;
    }
  }
  if (!found) found = findDeadline(`${title}. ${desc}. ${body}`, now);
  return {
    title,
    summary,
    category,
    deadline: found ? found.date : null,
    deadlineConfidence: found ? found.confidence : null,
    deadlineSource: found ? found.snippet : '',
  };
}

// ---------- CSV ----------

export function toCsv(rows) {
  const esc = (v) => {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // neutralise spreadsheet formulas
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(esc).join(',')).join('\r\n');
}
