import assert from 'node:assert/strict';
import { test } from 'node:test';
import { usesNativeSchedule } from '../server/schedule.ts';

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
