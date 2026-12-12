import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectAlerts, type DayStats } from '../server/alerts.ts';

function series(views: readonly number[], subs: { gained: number; lost: number } = { gained: 5, lost: 1 }): DayStats[] {
  return views.map((v, i) => ({
    day: `2026-01-${String(i + 1).padStart(2, '0')}`,
    views: v,
    subsGained: subs.gained,
    subsLost: subs.lost,
  }));
}

const steady = (n: number, around = 1000): number[] => Array.from({ length: n }, (_, i) => around + (i % 2 === 0 ? 30 : -30));

test('flags a views spike on the latest day', () => {
  const alerts = detectAlerts(series([...steady(28), 3000]), 1);
  assert.deepEqual(alerts.map((a) => a.kind), ['views_spike']);
  assert.equal(alerts[0]?.ref, '2026-01-29');
});

test('flags a views drop', () => {
  const alerts = detectAlerts(series([...steady(28), 400]), 1);
  assert.deepEqual(alerts.map((a) => a.kind), ['views_drop']);
});

test('stays quiet on normal days', () => {
  assert.deepEqual(detectAlerts(series([...steady(28), 1100]), 1), []);
});

test('needs at least 14 days of baseline', () => {
  assert.deepEqual(detectAlerts(series([...steady(10), 5000]), 1), []);
});

test('ignores tiny channels where noise dominates', () => {
  assert.deepEqual(detectAlerts(series([...steady(28, 20), 200]), 1), []);
});

test('flags net subscriber loss', () => {
  const alerts = detectAlerts(series(steady(20), { gained: 2, lost: 9 }), 1);
  assert.deepEqual(alerts.map((a) => a.kind), ['subs_net_loss']);
  assert.match(alerts[0]?.message ?? '', /−9/);
});

test('checks every day in the lookback window', () => {
  const views = [...steady(28), 3000, 1000, 3200];
  assert.equal(detectAlerts(series(views), 3).filter((a) => a.kind === 'views_spike').length, 2);
});
