// Pure performance maths: Pacific-time days, views at a given age, fair scores, group insights, retention summary. No I/O.

const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

// ---------- Pacific-time days (YouTube Analytics and Facebook Page insights report in Pacific time) ----------
const PT_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' });

export function shiftDay(day: string, delta: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

/** Pacific calendar date as YYYY-MM-DD, offset by `deltaDays`. */
export function ptDay(deltaDays = 0, now = Date.now()): string {
  return shiftDay(PT_DAY.format(now), deltaDays);
}

/** Epoch ms at which a Pacific day starts: 08:00 UTC in winter, 07:00 UTC in summer. */
export function ptMidnight(day: string): number {
  const summer = Date.parse(`${day}T07:00:00Z`);
  return PT_DAY.format(summer) === day ? summer : summer + HOUR_MS;
}

// ---------- Views over time ----------
/** `exact` is false for old once-a-day snapshots, whose time of day was not saved. */
export type Point = { at: number; views: number; exact: boolean };
export type VideoHistory = { publishedAt: number; points: readonly Point[] };

const pointsAfter = (v: VideoHistory): Point[] => v.points.filter((p) => p.at > v.publishedAt).sort((a, b) => a.at - b.at);

/** Lifetime views at time `t`, linear between known points; 0 up to publishing and flat after the last point. */
function viewsAt(v: VideoHistory, t: number): number {
  if (t <= v.publishedAt) return 0;
  let a: { at: number; views: number } = { at: v.publishedAt, views: 0 };
  for (const b of pointsAfter(v)) {
    if (t <= b.at) return a.views + ((b.views - a.views) * (t - a.at)) / (b.at - a.at);
    a = b;
  }
  return a.views;
}

/**
 * YouTube Analytics lags 2-3 days, so Pacific days after `afterDay` (its last row) get an estimate from the
 * public view counts saved at each sync.
 */
export function estimateRecentViews(videos: readonly VideoHistory[], afterDay: string, now: number): { day: string; views: number }[] {
  const total = (t: number): number => videos.reduce((n, v) => n + viewsAt(v, t), 0);
  const out: { day: string; views: number }[] = [];
  const last = ptDay(0, now);
  for (let day = shiftDay(afterDay, 1); day <= last; day = shiftDay(day, 1)) {
    const end = Math.min(ptMidnight(shiftDay(day, 1)), now);
    out.push({ day, views: Math.max(0, Math.round(total(end) - total(ptMidnight(day)))) });
  }
  return out;
}

const MAX_GAP_MS = 48 * HOUR_MS;

/** Views a video had when it was `ageHours` old, or null when no two nearby measurements surround that moment. */
export function viewsAtAge(v: VideoHistory, ageHours: number): { views: number; exact: boolean } | null {
  const t = v.publishedAt + ageHours * HOUR_MS;
  let a: Point = { at: v.publishedAt, views: 0, exact: true };
  for (const b of pointsAfter(v)) {
    if (b.at < t) {
      a = b;
      continue;
    }
    const gap = b.at - a.at;
    if (gap > MAX_GAP_MS) return null;
    return { views: a.views + ((b.views - a.views) * (t - a.at)) / gap, exact: a.exact && b.exact && gap <= 6 * HOUR_MS };
  }
  return null;
}

export function median(xs: readonly number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const hi = s[mid] ?? 0;
  return s.length % 2 ? hi : ((s[mid - 1] ?? hi) + hi) / 2;
}

/** Ages videos are compared at, oldest first: 7 days, 3 days, 1 day. */
const CHECKPOINT_HOURS: readonly number[] = [168, 72, 24];
const MIN_PEERS = 5;

export type Verdict = 'above' | 'typical' | 'below';
export type Score =
  | { kind: 'scored'; ageHours: number; views: number; typical: number; ratio: number; verdict: Verdict; peers: number; exact: boolean }
  | { kind: 'too_new' }
  | { kind: 'no_data' };

/**
 * Views at a fixed age divided by the median of the account's other videos at the same age, so a new video is never
 * compared with an old one's lifetime total. Uses the oldest checkpoint the video has reached with enough peers.
 */
export function scoreVideos(videos: readonly (VideoHistory & { id: string })[], now: number): Map<string, Score> {
  const byAge = CHECKPOINT_HOURS.map((h) => ({
    h,
    views: new Map(videos.flatMap((v) => {
      const r = viewsAtAge(v, h);
      // One day in, a once-a-day snapshot is too blurry to judge by.
      return r && (h > 24 || r.exact) ? [[v.id, r] as const] : [];
    })),
  }));
  const out = new Map<string, Score>();
  for (const v of videos) {
    let score: Score = now - v.publishedAt < DAY_MS ? { kind: 'too_new' } : { kind: 'no_data' };
    for (const { h, views } of byAge) {
      const own = views.get(v.id);
      if (!own) continue;
      const peers = [...views].flatMap(([id, r]) => (id === v.id ? [] : [r.views]));
      const typical = median(peers);
      if (peers.length < MIN_PEERS || !typical) continue;
      const ratio = own.views / typical;
      score = {
        kind: 'scored', ageHours: h, views: Math.round(own.views), typical: Math.round(typical), ratio,
        verdict: ratio >= 1.5 ? 'above' : ratio <= 1 / 1.5 ? 'below' : 'typical', peers: peers.length, exact: own.exact,
      };
      break;
    }
    out.set(v.id, score);
  }
  return out;
}

// ---------- What works ----------
export type Signal = 'too_little' | 'none' | 'early' | 'consistent';
export type GroupInsight = { group: string; n: number; lift: number; signal: Signal };

const PRIOR = 2; // every group also counts two exactly-typical videos, so one lucky video cannot top the list

/** Middle score per group, pulled towards 1 for small groups, best first. The median keeps one flop or hit from deciding. */
export function groupInsights(rows: readonly { group: string | null; ratio: number }[]): GroupInsight[] {
  const groups = new Map<string, number[]>();
  for (const r of rows) {
    if (r.group !== null) groups.set(r.group, [...(groups.get(r.group) ?? []), Math.log(Math.max(r.ratio, 0.05))]);
  }
  return [...groups].map(([group, logs]): GroupInsight => {
    const n = logs.length;
    const middle = ((median(logs) ?? 0) * n) / (n + PRIOR);
    const sameSide = logs.filter((x) => Math.sign(x) === Math.sign(middle)).length / n;
    const lift = Math.exp(middle);
    const gap = Math.abs(lift - 1);
    const signal: Signal = n < 3 ? 'too_little' : gap < 0.1 ? 'none' : n >= 5 && sameSide >= 0.8 && gap >= 0.15 ? 'consistent' : 'early';
    return { group, n, lift, signal };
  }).sort((a, b) => b.lift - a.lift);
}

/** Shows posted under two names. */
const SAME_SHOW: ReadonlyMap<string, string> = new Map([['magic emperor', 'Demonic Emperor']]);

export const showName = (world: string): string => SAME_SHOW.get(world.trim().toLowerCase()) ?? world.trim();

/** "What If You Reincarnated in Naruto… 100 Turns?" or "Reborn in Naruto… 100 Turns" -> world "Naruto", hook "100 Turns?". Other titles have no world. */
export function parseTitle(title: string): { world: string | null; hook: string | null } {
  const m = /(?:reincarnated|reborn) (?:in|into|as) (.+?)\s*(?:…|\.{3}|[.:?!]|\n|$)\s*([^\n]*)/i.exec(title);
  const world = m?.[1]?.trim() || null;
  return { world: world && showName(world), hook: m?.[2]?.trim() || null };
}

export function hookGroup(hook: string | null): string | null {
  if (!hook) return null;
  return /\d|\b(one|two|three|four|five|six|seven|eight|nine|ten|hundred|thousand|zero)\b/i.test(hook) ? 'Number in the hook' : 'No number in the hook';
}

export function lengthGroup(sec: number | null): string | null {
  return sec === null ? null : sec < 45 ? 'Under 45 s' : sec <= 60 ? '45–60 s' : 'Over 60 s';
}

/** Local time of day on this PC. */
export function timeGroup(publishedAt: number): string {
  const h = new Date(publishedAt).getHours();
  return h < 5 ? 'Night (12–5 am)' : h < 12 ? 'Morning (5 am–12 pm)' : h < 17 ? 'Afternoon (12–5 pm)' : 'Evening (5 pm–12 am)';
}

// ---------- Retention ----------
export type RetentionPoint = { ratio: number; watch: number };
export type RetentionSummary = { hold3s: number; dropAtSec: number; dropPoints: number; end: number };

/**
 * hold3s: share of the opening audience still there at 3 s. dropAtSec: start of the steepest fall over 5% of the video
 * after that, and dropPoints its size. Watch ratios can pass 100% because replays count.
 */
export function summarizeRetention(curve: readonly RetentionPoint[], durationSec: number): RetentionSummary | null {
  const c = [...curve].sort((a, b) => a.ratio - b.ratio);
  const first = c[0];
  const last = c.at(-1);
  if (!first || !last || c.length < 20 || durationSec <= 6 || first.watch <= 0) return null;
  const at3 = c.find((p) => p.ratio * durationSec >= 3) ?? last;
  const span = Math.round(c.length / 20);
  let dropAtSec = 0;
  let drop = 0;
  for (const [i, a] of c.entries()) {
    const b = c[i + span];
    if (b && a.ratio * durationSec >= 3 && a.watch - b.watch > drop) {
      drop = a.watch - b.watch;
      dropAtSec = a.ratio * durationSec;
    }
  }
  return { hold3s: at3.watch / first.watch, dropAtSec: Math.round(dropAtSec), dropPoints: Math.round(drop * 100), end: last.watch };
}
