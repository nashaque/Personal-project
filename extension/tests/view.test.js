import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSections, badgeFor, summaryCounts } from '../lib/view.js';

const NOW = new Date(2026, 11, 18);
const mk = (id, extra) => ({
  id, url: `https://x.org/${id}`, title: `T${id}`, summary: '', category: 'prize', sender: '', group: '',
  deadline: null, needsCheck: false, done: false, status: 'done', addedAt: Number(id.replace(/\D/g, '')) || 0, ...extra,
});
const items = Object.fromEntries(
  [
    mk('a1', { deadline: '2026-12-25' }), // 7 days: closing
    mk('a2', { deadline: '2026-12-19' }), // 1 day: closing, sorts first
    mk('a3', { deadline: '2027-02-01' }), // upcoming
    mk('a4', { deadline: '2026-12-01' }), // expired
    mk('a5', { category: 'scholarship' }), // wants deadline, none -> check
    mk('a6', { category: 'news' }), // no deadline expected
    mk('a7', { deadline: '2026-12-20', done: true }), // done wins over closing
    mk('a8', { category: 'tool', needsCheck: true, reason: 'blocked site' }), // needsCheck -> check
  ].map((i) => [i.id, i])
);

test('buckets and ordering', () => {
  const s = buildSections(items, {}, NOW);
  const keys = s.map((x) => x.key);
  assert.deepEqual(keys, ['closing', 'upcoming', 'check', 'other', 'expired', 'done']);
  const by = Object.fromEntries(s.map((x) => [x.key, x.items.map((i) => i.id)]));
  assert.deepEqual(by.closing, ['a2', 'a1']);
  assert.deepEqual(by.upcoming, ['a3']);
  assert.deepEqual(by.check.sort(), ['a5', 'a8']);
  assert.deepEqual(by.other, ['a6']);
  assert.deepEqual(by.expired, ['a4']);
  assert.deepEqual(by.done, ['a7']);
  assert.ok(s.find((x) => x.key === 'expired').collapsed);
  assert.ok(!s.find((x) => x.key === 'closing').collapsed);
});

test('category and text filters', () => {
  const only = buildSections(items, { cat: 'news' }, NOW);
  assert.equal(only.length, 1);
  assert.equal(only[0].items[0].id, 'a6');
  const q = buildSections(items, { q: 'x.org/a3' }, NOW);
  assert.deepEqual(q.flatMap((s) => s.items.map((i) => i.id)), ['a3']);
  assert.deepEqual(buildSections(items, { q: 'nomatch' }, NOW), []);
});

test('badges', () => {
  assert.deepEqual(badgeFor(items.a2, NOW), { text: 'Tomorrow', kind: 'soon' });
  assert.equal(badgeFor(items.a1, NOW).text, '7 days left');
  assert.equal(badgeFor(items.a3, NOW).kind, '');
  assert.equal(badgeFor(items.a4, NOW).text, 'Closed 17d ago');
  assert.equal(badgeFor(items.a8, NOW).kind, 'check');
  assert.equal(badgeFor({ deadline: '2026-12-18' }, NOW).text, 'Today');
});

test('summary counts exclude done items from "closing"', () => {
  const c = summaryCounts(items, NOW);
  assert.equal(c.total, 8);
  assert.equal(c.closing, 2);
});
