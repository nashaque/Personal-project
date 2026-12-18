import test from 'node:test';
import assert from 'node:assert/strict';
import { findDeadline, categorize, analyze, normalizeUrl, daysUntil, parseHtml, toCsv } from '../lib/extract.js';

const NOW = new Date(2026, 11, 18); // 18 Dec 2026

test('findDeadline: explicit cue wins over other dates', () => {
  const r = findDeadline('Applications open 1 November 2026. Deadline: 15 January 2027. Results announced 1 March 2027.', NOW);
  assert.equal(r.date, '2027-01-15');
  assert.equal(r.confidence, 'high');
});

test('findDeadline: month-first, ordinals and commas', () => {
  assert.equal(findDeadline('Apply by January 31st, 2027 to be considered', NOW).date, '2027-01-31');
});

test('findDeadline: ISO and numeric day-first', () => {
  assert.equal(findDeadline('Closing date: 2027-02-10', NOW).date, '2027-02-10');
  assert.equal(findDeadline('Last date to apply 05/03/2027', NOW).date, '2027-03-05');
  // second number > 12 can only be the day
  assert.equal(findDeadline('Deadline 03/25/2027', NOW).date, '2027-03-25');
});

test('findDeadline: year-less date rolls to next year when long past', () => {
  assert.equal(findDeadline('Deadline: 10 January', NOW).date, '2027-01-10');
  assert.equal(findDeadline('Deadline: 20 December', NOW).date, '2026-12-20');
});

test('findDeadline: range uses the end date', () => {
  assert.equal(findDeadline('Applications close 1-15 March 2027', NOW).date, '2027-03-15');
});

test('findDeadline: ignores publication and event dates', () => {
  assert.equal(findDeadline('Published on 3 December 2026. Webinar held 12 January 2027.', NOW), null);
});

test('findDeadline: bare date with no cue is low confidence', () => {
  const r = findDeadline('Programme runs in Berlin, 20 February 2027', NOW);
  assert.equal(r.confidence, 'low');
});

test('findDeadline: deadline written after the date', () => {
  const r = findDeadline('15 January 2027 (deadline)', NOW);
  assert.equal(r.date, '2027-01-15');
  assert.equal(r.confidence, 'high');
});

test('findDeadline: nothing found', () => {
  assert.equal(findDeadline('A friendly page about circular economy.', NOW), null);
  assert.equal(findDeadline('', NOW), null);
});

test('findDeadline: rejects impossible dates', () => {
  assert.equal(findDeadline('Deadline: 31 February 2027', NOW), null);
});

test('categorize: titles from the shared group', () => {
  assert.equal(categorize({ title: 'Apply Now — MIT Climate & Energy Prize', description: 'For students with startup ideas' }), 'prize');
  assert.equal(categorize({ title: 'Call for proposals: Data Sharing for Circularity' }), 'prize');
  assert.equal(categorize({ title: 'Fully funded scholarship for master students' }), 'scholarship');
  assert.equal(categorize({ title: 'Climate Fellowship 2027 now open' }), 'fellowship');
  assert.equal(categorize({ title: 'We are hiring a data analyst', url: 'https://jobs.lever.co/acme/1' }), 'job');
  assert.equal(categorize({ title: 'A lovely day' }), 'other');
});

test('normalizeUrl strips trackers, fragments and non-http', () => {
  assert.equal(
    normalizeUrl('https://www.instagram.com/p/DgfuULkiDyE/?cnvx=MWo3bGdlMGQ5dzFvdA==#x'),
    'https://www.instagram.com/p/DgfuULkiDyE' // trailing slash dropped so /x and /x/ dedupe
  );
  assert.equal(normalizeUrl('https://a.com/x/?utm_source=wa&id=7'), 'https://a.com/x/?id=7');
  assert.equal(normalizeUrl('javascript:alert(1)'), null);
  assert.equal(normalizeUrl('not a url'), null);
});

test('daysUntil', () => {
  assert.equal(daysUntil('2026-12-18', NOW), 0);
  assert.equal(daysUntil('2026-12-25', NOW), 7);
  assert.equal(daysUntil('2026-12-10', NOW), -8);
  assert.equal(daysUntil(null, NOW), null);
});

test('parseHtml: meta, entities, scripts removed, JSON-LD', () => {
  const html = `<html><head><title>Fallback</title>
    <meta property="og:title" content="Rise &amp; Shine Fellowship">
    <meta content="Fully funded &quot;leadership&quot; programme" name="description">
    <script type="application/ld+json">{"@type":"JobPosting","validThrough":"2027-03-01T00:00"}</script>
    <script>var x = "Deadline 1 Jan 2020"</script></head>
    <body><h1>Hello</h1><style>.a{}</style><p>Apply by 2 February 2027</p></body></html>`;
  const p = parseHtml(html);
  assert.equal(p.title, 'Rise & Shine Fellowship');
  assert.equal(p.description, 'Fully funded "leadership" programme');
  assert.ok(!p.text.includes('2020'));
  assert.ok(p.text.includes('Apply by 2 February 2027'));
  assert.equal(p.structured[0].value, '2027-03-01T00:00');
});

test('analyze: page text beats a bare preview; structured data wins', () => {
  const html = `<title>Green Prize</title><meta name="description" content="A prize for climate startups">
    <p>Submissions close on 28 February 2027.</p>`;
  const r = analyze({ url: 'https://x.org/p', previewTitle: 'x.org', html, now: NOW });
  assert.equal(r.title, 'Green Prize');
  assert.equal(r.category, 'prize');
  assert.equal(r.deadline, '2027-02-28');
  const s = analyze({
    url: 'https://x.org/j',
    html: '<title>Analyst</title><script type="application/ld+json">{"validThrough":"2027-04-09"}</script><p>Deadline 1 March 2027</p>',
    now: NOW,
  });
  assert.equal(s.deadline, '2027-04-09');
});

test('analyze: preview-only still produces a result', () => {
  const r = analyze({
    url: 'https://cep.mit.edu/apply',
    previewTitle: 'Apply Now — MIT Climate & Energy Prize',
    description: 'For students with climatetech and energy start-up ideas that can change the world',
    now: NOW,
  });
  assert.equal(r.category, 'prize');
  assert.equal(r.deadline, null);
});

test('toCsv escapes quotes and neutralises formulas', () => {
  const csv = toCsv([['a', 'b,c', 'say "hi"', '=HYPERLINK("x")', null]]);
  assert.equal(csv, `a,"b,c","say ""hi""","'=HYPERLINK(""x"")",`);
});
