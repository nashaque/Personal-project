// Pure view logic for the side panel: filter + bucket + sort. Kept DOM-free so it can be tested.
import { daysUntil, hostOf, DEADLINE_CATEGORIES } from './extract.js';

export const SOON_DAYS = 7;

function matches(it, { cat = 'all', q = '' }) {
  if (cat !== 'all' && it.category !== cat) return false;
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  const hay = [it.title, it.summary, it.url, hostOf(it.url), it.sender, it.group, it.category].join(' ').toLowerCase();
  return needle.split(/\s+/).every((w) => hay.includes(w));
}

const byDeadline = (a, b) => (a.deadline || '').localeCompare(b.deadline || '') || (b.addedAt || 0) - (a.addedAt || 0);
const byNewest = (a, b) => (b.sharedAt || '').localeCompare(a.sharedAt || '') || (b.addedAt || 0) - (a.addedAt || 0);

/**
 * Returns sections in display order. Empty sections are omitted.
 *  closing  : deadline within SOON_DAYS (soonest first)
 *  upcoming : deadline later than that
 *  check    : wants a deadline but none found / unsure (newest first)
 *  other    : no deadline expected (news, tools, other)
 *  expired  : deadline passed (most recent first, collapsed)
 *  done     : marked done by the user (collapsed)
 */
export function buildSections(items, filters = {}, now = new Date()) {
  const list = Object.values(items).filter((it) => matches(it, filters));
  const buckets = { closing: [], upcoming: [], check: [], other: [], expired: [], done: [] };
  for (const it of list) {
    const left = daysUntil(it.deadline, now);
    if (it.done) buckets.done.push(it);
    else if (left != null && left < 0) buckets.expired.push(it);
    else if (left != null && left <= SOON_DAYS) buckets.closing.push(it);
    else if (left != null) buckets.upcoming.push(it);
    else if (DEADLINE_CATEGORIES.has(it.category) || it.needsCheck) buckets.check.push(it);
    else buckets.other.push(it);
  }
  buckets.closing.sort(byDeadline);
  buckets.upcoming.sort(byDeadline);
  buckets.expired.sort((a, b) => b.deadline.localeCompare(a.deadline));
  buckets.check.sort(byNewest);
  buckets.other.sort(byNewest);
  buckets.done.sort(byNewest);

  const meta = [
    ['closing', `Closing within ${SOON_DAYS} days`, false],
    ['upcoming', 'Upcoming deadlines', false],
    ['check', 'Needs a deadline check', false],
    ['other', 'No deadline expected', false],
    ['expired', 'Expired', true],
    ['done', 'Done / dismissed', true],
  ];
  return meta
    .filter(([key]) => buckets[key].length)
    .map(([key, title, collapsed]) => ({ key, title, collapsed, items: buckets[key] }));
}

export function badgeFor(it, now = new Date()) {
  const left = daysUntil(it.deadline, now);
  if (left == null) return { text: it.status === 'pending' ? 'Reading…' : 'No deadline', kind: it.needsCheck ? 'check' : '' };
  if (left < 0) return { text: `Closed ${-left}d ago`, kind: '' };
  if (left === 0) return { text: 'Today', kind: 'soon' };
  if (left === 1) return { text: 'Tomorrow', kind: 'soon' };
  return { text: `${left} days left`, kind: left <= SOON_DAYS ? 'soon' : '' };
}

export function summaryCounts(items, now = new Date()) {
  const all = Object.values(items).filter((i) => !i.done);
  const closing = all.filter((i) => {
    const d = daysUntil(i.deadline, now);
    return d != null && d >= 0 && d <= SOON_DAYS;
  }).length;
  return { total: Object.keys(items).length, closing, pending: all.filter((i) => i.status === 'pending').length };
}
