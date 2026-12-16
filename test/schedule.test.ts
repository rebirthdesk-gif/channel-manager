import assert from 'node:assert/strict';
import { test } from 'node:test';
import { autoRetryDue, parseSqliteUtc, usesNativeSchedule } from '../server/schedule.ts';

const now = Date.parse('2026-12-10T12:00:00.000Z');
const inMin = (m: number): string => new Date(now + m * 60_000).toISOString();

test('public YouTube and Facebook targets inside the window schedule natively', () => {
  assert.equal(usesNativeSchedule('youtube', 'public', inMin(60), now), true);
  assert.equal(usesNativeSchedule('facebook', 'public', inMin(28 * 24 * 60), now), true);
});

test('too soon or too far ahead waits on the PC instead', () => {
  assert.equal(usesNativeSchedule('youtube', 'public', inMin(19), now), false);
  assert.equal(usesNativeSchedule('facebook', 'public', inMin(28 * 24 * 60 + 1), now), false);
  assert.equal(usesNativeSchedule('youtube', 'public', null, now), false);
  assert.equal(usesNativeSchedule('youtube', 'public', inMin(2 * 24 * 60), now), true);
  assert.equal(usesNativeSchedule('youtube', 'public', inMin(2 * 24 * 60 + 1), now), false); // daily upload quota
});

test('other platforms and non-public privacy never schedule natively', () => {
  assert.equal(usesNativeSchedule('instagram', 'public', inMin(60), now), false);
  assert.equal(usesNativeSchedule('tiktok', 'PUBLIC_TO_EVERYONE', inMin(60), now), false);
  assert.equal(usesNativeSchedule('youtube', 'unlisted', inMin(60), now), false);
  assert.equal(usesNativeSchedule('facebook', 'draft', inMin(60), now), false);
});

// Regression: Instagram targets that failed once stayed 'failed' until a manual Retry, so they went live 1-2 days
// after YouTube/Facebook and in batches. They are now re-queued automatically.
const min = 60_000;
test('a failed Instagram upload is re-queued after a pause, twice at most', () => {
  const err = 'Instagram upload failed (400): ProcessingFailedError';
  assert.equal(autoRetryDue('instagram', err, 1, now - 9 * min, now), false); // still backing off
  assert.equal(autoRetryDue('instagram', err, 1, now - 10 * min, now), true);
  assert.equal(autoRetryDue('instagram', err, 2, now - 29 * min, now), false);
  assert.equal(autoRetryDue('instagram', err, 2, now - 30 * min, now), true);
  assert.equal(autoRetryDue('instagram', err, 3, now - 24 * 60 * min, now), false); // gave up: needs a human
});

test('auto retry never touches risky or unrelated failures', () => {
  const old = now - 60 * min;
  assert.equal(autoRetryDue('instagram', 'Instagram publish failed (400): x', 1, old, now), false); // may be live
  assert.equal(autoRetryDue('instagram', 'Instagram posting needs the Facebook connection.', 1, old, now), false);
  assert.equal(autoRetryDue('instagram', 'Interrupted by a Channel Manager restart. Check the platform.', 1, old, now), false);
  assert.equal(autoRetryDue('instagram', 'Instagram upload failed', 0, old, now), false); // pre-counter rows stay manual
  assert.equal(autoRetryDue('instagram', null, 1, old, now), false);
  assert.equal(autoRetryDue('tiktok', 'TikTok failed', 1, old, now), false);
  assert.equal(autoRetryDue('youtube', 'Instagram upload failed', 1, old, now), false);
});

test('parseSqliteUtc reads datetime(now) text as UTC and rejects garbage', () => {
  assert.equal(parseSqliteUtc('2026-12-10 12:00:00'), now);
  assert.equal(parseSqliteUtc('not a date'), null);
  assert.equal(parseSqliteUtc(''), null);
});
