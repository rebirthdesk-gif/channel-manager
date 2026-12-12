import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectAlerts, viewGainsFromSnapshots } from '../server/alerts.ts';

test('TikTok daily view gains from per-video lifetime counters', () => {
  const rows = [
    { video: 'a', day: '2026-11-25', views: 100 },
    { video: 'a', day: '2026-11-26', views: 150 },
    { video: 'b', day: '2026-11-26', views: 40 }, // new video: counts in full
    { video: 'a', day: '2026-11-28', views: 210 }, // one day missed -> span 2
    { video: 'b', day: '2026-11-28', views: 35 }, // counters never count negative
  ];
  assert.deepEqual(viewGainsFromSnapshots(rows), [
    { day: '2026-11-26', views: 90, span: 1 },
    { day: '2026-11-28', views: 60, span: 2 },
  ]);
});
import { parseInsights, parsePageInsights } from '../server/json.ts';

test('Facebook Page insights: end_time closes the previous day', () => {
  const json = {
    data: [
      { name: 'page_media_view', period: 'day', values: [
        { value: 120, end_time: '2026-11-27T08:00:00+0000' },
        { value: '95', end_time: '2026-11-28T08:00:00+0000' },
      ] },
      { name: 'page_fans_country', period: 'day', values: [{ value: { JP: 3 }, end_time: '2026-11-28T08:00:00+0000' }] },
    ],
  };
  assert.deepEqual(parsePageInsights(json), [
    { metric: 'page_media_view', day: '2026-11-26', value: 120 },
    { metric: 'page_media_view', day: '2026-11-27', value: 95 },
  ]);
});

test('parses total_value insights (account metrics)', () => {
  const json = {
    data: [
      { name: 'reach', period: 'day', total_value: { value: 1234 }, id: '1/insights/reach/day' },
      { name: 'views', period: 'day', total_value: { value: '5678' } },
    ],
  };
  assert.deepEqual([...parseInsights(json)], [['reach', 1234], ['views', 5678]]);
});

test('sums values[] insights (time series / media lifetime)', () => {
  const json = { data: [{ name: 'saved', values: [{ value: 3 }, { value: 4, end_time: '2026-11-28T08:00:00+0000' }] }] };
  assert.equal(parseInsights(json).get('saved'), 7);
});

test('ignores malformed insights payloads', () => {
  assert.equal(parseInsights({ error: { message: 'x' } }).size, 0);
  assert.equal(parseInsights(null).size, 0);
  assert.equal(parseInsights({ data: [{ period: 'day' }, 'junk'] }).size, 0);
});

test('alert wording follows the platform labels', () => {
  const days = Array.from({ length: 29 }, (_, i) => ({
    day: `2026-01-${String(i + 1).padStart(2, '0')}`,
    views: i === 28 ? 4000 : 1000 + (i % 2 ? 30 : -30),
    subsGained: 1,
    subsLost: i === 28 ? 6 : 0,
  }));
  const messages = detectAlerts(days, 1, { metric: 'Reach', audience: 'follower' }).map((a) => a.message);
  assert.match(messages[0] ?? '', /^Reach spiked/);
  assert.match(messages[1] ?? '', /^Net follower loss/);
});

test('YouTube views after the Analytics lag are estimated from live per-video counts', async () => {
  const { estimateRecentViews } = await import('../server/alerts.ts');
  const videos = [
    { publishedDay: '2026-12-05', snaps: [{ day: '2026-12-07', views: 1279 }] }, // 3 days from 0 → 1279
    { publishedDay: '2026-12-07', snaps: [{ day: '2026-12-07', views: 152 }] },
  ];
  const est = estimateRecentViews(videos, '2026-12-04', '2026-12-07');
  assert.deepEqual(est.map((e) => e.day), ['2026-12-05', '2026-12-06', '2026-12-07']);
  assert.equal(est.reduce((n, e) => n + e.views, 0), 1279 + 152); // totals preserved through rounding
  assert.equal(est.at(-1)?.views, 426 + 152);
  assert.deepEqual(estimateRecentViews(videos, '2026-12-07', '2026-12-07'), []); // nothing after today
  assert.equal(estimateRecentViews([], "2026-12-04", "2026-12-05").at(0)?.views, 0);
});
