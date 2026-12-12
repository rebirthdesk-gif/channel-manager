// Pure anomaly detection over the daily Analytics series. No I/O, so it is unit-tested directly.

/**
 * Daily view gains from per-video lifetime counters (platforms without daily insights, e.g. TikTok).
 * For each snapshot day after the first: sum of (views now - views at the previous snapshot day) over videos
 * seen on both days, plus the full views of videos first seen that day. `span` > 1 means days were missed,
 * so the gain covers more than one day.
 */
export function viewGainsFromSnapshots(rows: readonly { video: string; day: string; views: number }[]): { day: string; views: number; span: number }[] {
  const byDay = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const m = byDay.get(r.day) ?? new Map<string, number>();
    m.set(r.video, r.views);
    byDay.set(r.day, m);
  }
  const days = [...byDay.keys()].sort();
  const out: { day: string; views: number; span: number }[] = [];
  for (let i = 1; i < days.length; i++) {
    const prevDay = days[i - 1];
    const day = days[i];
    if (!prevDay || !day) continue;
    const prev = byDay.get(prevDay) ?? new Map<string, number>();
    let gained = 0;
    for (const [video, views] of byDay.get(day) ?? []) gained += Math.max(0, views - (prev.get(video) ?? 0));
    const span = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${prevDay}T00:00:00Z`)) / 86_400_000);
    out.push({ day, views: gained, span });
  }
  return out;
}

export type DayStats = { day: string; views: number; subsGained: number; subsLost: number };

export type Alert = {
  kind: 'views_spike' | 'views_drop' | 'subs_net_loss';
  ref: string; // the day the alert is about
  message: string;
};

const BASELINE_DAYS = 28;
const MIN_BASELINE_DAYS = 14;
const MIN_BASELINE_VIEWS = 50; // below this, day-to-day noise is too large to call anything a spike or drop

function mean(xs: readonly number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function stdev(xs: readonly number[], m: number): number {
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / xs.length);
}

const fmt = (n: number): string => Math.round(n).toLocaleString('en-US');

/**
 * Checks each of the last `lookback` days against the 28 days before it.
 * `days` must be sorted ascending and contain only days whose Analytics data is final.
 */
export function detectAlerts(
  days: readonly DayStats[],
  lookback = 7,
  { metric, audience }: { metric: string; audience: string } = { metric: 'Views', audience: 'subscriber' },
): Alert[] {
  const alerts: Alert[] = [];
  for (let i = Math.max(0, days.length - lookback); i < days.length; i++) {
    const day = days[i];
    if (!day) continue;

    const baseline = days.slice(Math.max(0, i - BASELINE_DAYS), i).map((d) => d.views);
    if (baseline.length >= MIN_BASELINE_DAYS) {
      const m = mean(baseline);
      if (m >= MIN_BASELINE_VIEWS) {
        const sd = stdev(baseline, m);
        if (day.views >= 2 * m && day.views > m + 3 * sd) {
          alerts.push({
            kind: 'views_spike',
            ref: day.day,
            message: `${metric} spiked on ${day.day}: ${fmt(day.views)} vs ~${fmt(m)}/day usual (${(day.views / m).toFixed(1)}×).`,
          });
        } else if (day.views <= 0.5 * m) {
          alerts.push({
            kind: 'views_drop',
            ref: day.day,
            message: `${metric} dropped on ${day.day}: ${fmt(day.views)} vs ~${fmt(m)}/day usual (${Math.round((1 - day.views / m) * 100)}% lower).`,
          });
        }
      }
    }

    const net = day.subsGained - day.subsLost;
    if (net < 0) {
      alerts.push({
        kind: 'subs_net_loss',
        ref: day.day,
        message: `Net ${audience} loss on ${day.day}: +${fmt(day.subsGained)} / −${fmt(day.subsLost)} (${fmt(net)}).`,
      });
    }
  }
  return alerts;
}

const shiftDay = (day: string, delta: number): string => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
};

export type VideoHistory = { publishedDay: string; snaps: { day: string; views: number }[] };

/**
 * YouTube Analytics lags 2-3 days, so days after `afterDay` (its last row) get an estimate from the
 * live per-video view counts saved at each sync: cumulative views are interpolated linearly between
 * known points (0 the day before publishing, then each snapshot) and differenced per day.
 */
export function estimateRecentViews(videos: VideoHistory[], afterDay: string, today: string): { day: string; views: number }[] {
  const cumAt = (v: VideoHistory, day: string): number => {
    const pts = [{ day: shiftDay(v.publishedDay, -1), views: 0 }, ...v.snaps.filter((s) => s.day >= v.publishedDay)];
    const first = pts[0];
    if (!first || day <= first.day) return 0;
    for (const [i, b] of pts.entries()) {
      const a = pts[i - 1];
      if (a && day <= b.day) {
        const span = (Date.parse(b.day) - Date.parse(a.day)) / 86_400_000;
        const done = (Date.parse(day) - Date.parse(a.day)) / 86_400_000;
        return a.views + ((b.views - a.views) * done) / span;
      }
    }
    return pts.at(-1)?.views ?? 0; // after the last sync: no new views known yet
  };
  const total = (day: string): number => Math.round(videos.reduce((n, v) => n + cumAt(v, day), 0));
  const out: { day: string; views: number }[] = [];
  for (let day = shiftDay(afterDay, 1); day <= today; day = shiftDay(day, 1)) {
    out.push({ day, views: Math.max(0, total(day) - total(shiftDay(day, -1))) });
  }
  return out;
}
