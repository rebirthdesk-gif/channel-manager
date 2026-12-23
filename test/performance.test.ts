import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  estimateRecentViews, groupInsights, hookGroup, parseTitle, ptDay, ptMidnight, scoreVideos, summarizeRetention, viewsAtAge, type Point,
} from '../server/performance.ts';

const H = 3_600_000;
const t0 = Date.parse('2026-12-10T08:00:00Z'); // midnight Pacific
const pts = (...p: [hours: number, views: number][]): Point[] => p.map(([h, views]) => ({ at: t0 + h * H, views, exact: true }));

test('Pacific days follow Los Angeles, in winter and summer', () => {
  assert.equal(ptDay(0, Date.parse('2026-12-23T07:59:00Z')), '2026-12-22');
  assert.equal(ptDay(-1, Date.parse('2026-12-23T08:00:00Z')), '2026-12-22');
  assert.equal(ptMidnight('2026-12-10'), t0);
  assert.equal(ptMidnight('2026-07-10'), Date.parse('2026-07-10T07:00:00Z'));
});

// Regression: local-day snapshots were treated as Pacific days, which moved views to the wrong day for UTC+8.
test('recent-day estimates split views at Pacific midnight and stop at now', () => {
  const v = { publishedAt: t0, points: pts([24, 240], [36, 360]) };
  assert.deepEqual(estimateRecentViews([v], '2026-12-09', t0 + 36 * H), [{ day: '2026-12-10', views: 240 }, { day: '2026-12-11', views: 120 }]);
});

test('viewsAtAge interpolates, and refuses gaps and the future', () => {
  assert.deepEqual(viewsAtAge({ publishedAt: t0, points: pts([70, 700], [74, 740]) }, 72), { views: 720, exact: true });
  assert.equal(viewsAtAge({ publishedAt: t0, points: pts([1, 10], [100, 900]) }, 72), null);
  assert.equal(viewsAtAge({ publishedAt: t0, points: pts([10, 10]) }, 24), null);
});

test('a new video is compared with others at its own age, not with lifetime totals', () => {
  const old = Array.from({ length: 5 }, (_, i) => ({ id: `old${i}`, publishedAt: t0, points: pts([23, 95], [25, 105], [71, 5000], [73, 5000], [167, 9000], [169, 9000]) }));
  const fresh = { id: 'new', publishedAt: t0, points: pts([23, 190], [25, 210]) };
  const s = scoreVideos([...old, fresh], t0 + 26 * H).get('new');
  assert.ok(s?.kind === 'scored');
  assert.deepEqual([s.ageHours, s.views, s.typical, s.ratio, s.verdict], [24, 200, 100, 2, 'above']);
});

test('no verdict without five comparable videos or before a day has passed', () => {
  const v = { id: 'a', publishedAt: t0, points: pts([23, 10], [25, 12]) };
  assert.equal(scoreVideos([v], t0 + 30 * H).get('a')?.kind, 'no_data');
  assert.equal(scoreVideos([v], t0 + 5 * H).get('a')?.kind, 'too_new');
});

test('group insights shrink small groups and label weak evidence', () => {
  const rows = [{ group: 'lucky', ratio: 4 }, ...Array.from({ length: 6 }, () => ({ group: 'solid', ratio: 2 })), { group: null, ratio: 9 }];
  const g = groupInsights(rows);
  assert.deepEqual(g.map((x) => [x.group, x.n, x.signal]), [['solid', 6, 'consistent'], ['lucky', 1, 'too_little']]);
  assert.ok((g[1]?.lift ?? 9) < 2);
});

// Regression: one Short with 64 views pulled every group it belonged to far below usual.
test('one flop does not decide a group', () => {
  const g = groupInsights([1, 1.05, 1, 0.98, 1.02, 0.05].map((ratio) => ({ group: 'morning', ratio })));
  assert.ok(Math.abs((g[0]?.lift ?? 0) - 1) < 0.05);
  assert.equal(g[0]?.signal, 'none');
});

test('titles split into world and hook', () => {
  assert.deepEqual(parseTitle('What If You Reincarnated in One Punch Man… 3 Lifts?'), { world: 'One Punch Man', hook: '3 Lifts?' });
  assert.deepEqual(parseTitle('What If You Reincarnated in Frieren. Bounty 5000?'), { world: 'Frieren', hook: 'Bounty 5000?' });
  assert.deepEqual(parseTitle('My day'), { world: null, hook: null });
  // Regression: the title style used since 26 Dec 2026 had no world, so those videos were left out of the groups.
  assert.deepEqual(parseTitle("Reborn in Hunter x Hunter… Your Only Goal: Don't Die Twice"), { world: 'Hunter x Hunter', hook: "Your Only Goal: Don't Die Twice" });
  assert.equal(parseTitle('Reborn in Magic Emperor… 1 Line No Monster Can Cross').world, 'Demonic Emperor');
  assert.equal(hookGroup('Rewind One Second?'), 'Number in the hook');
  assert.equal(hookGroup('Weak Lungs?'), 'No number in the hook');
});

test('retention summary finds the hold at 3 s and the steepest later drop', () => {
  const curve = Array.from({ length: 100 }, (_, i) => ({ ratio: (i + 1) / 100, watch: i < 5 ? 1 : i < 50 ? 0.8 : 0.4 }));
  const r = summarizeRetention(curve, 60);
  assert.ok(r);
  assert.equal(r.hold3s, 1);
  assert.equal(r.dropPoints, 40);
  assert.ok(r.dropAtSec >= 27 && r.dropAtSec <= 31);
  assert.equal(summarizeRetention([], 60), null);
});
