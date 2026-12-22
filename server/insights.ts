// The Insights page: every Short scored against others at the same age, what the good ones share, and where viewers leave.
import { db } from './db.ts';
import { int, optStr, str } from './json.ts';
import {
  groupInsights, hookGroup, lengthGroup, parseTitle, scoreVideos, summarizeRetention, timeGroup,
  type GroupInsight, type RetentionPoint, type RetentionSummary, type Score,
} from './performance.ts';
import { loadPoints, type SamplePlatform } from './samples.ts';

export type ShortRow = {
  id: string; title: string; url: string | null; thumbnail: string | null; published_at: string; duration_sec: number | null;
  world: string | null; hook: string | null; views: number | null; score: Score;
  /** YouTube: average share of the video watched, and share of plays that went past the first frame. */
  avg_pct: number | null; engaged_pct: number | null; retention: RetentionSummary | null;
  /** Instagram: average seconds watched, and share of viewers who skipped in the first 3 seconds. */
  avg_sec: number | null; skip_pct: number | null;
};
export type PlatformInsights = { shorts: ShortRow[]; groups: Record<'world' | 'hook' | 'length' | 'time', GroupInsight[]> };
export type Insights = Record<SamplePlatform, PlatformInsights>;

const num = (u: unknown): number | null => (typeof u === 'number' ? u : null);

export function retentionCurve(videoId: string): RetentionPoint[] {
  return db.prepare('SELECT ratio, watch FROM yt_retention WHERE video_id = ? ORDER BY ratio').all(videoId)
    .map((r) => ({ ratio: Number(r.ratio), watch: Number(r.watch) }));
}

type Base = Omit<ShortRow, 'world' | 'hook' | 'score'>;

function build(platform: SamplePlatform, rows: Base[], now: number): PlatformInsights {
  const points = loadPoints(platform);
  const scores = scoreVideos(rows.map((r) => ({ id: r.id, publishedAt: Date.parse(r.published_at), points: points.get(r.id) ?? [] })), now);
  const shorts = rows.map((r): ShortRow => ({ ...r, ...parseTitle(r.title), score: scores.get(r.id) ?? { kind: 'no_data' } }));
  const by = (group: (s: ShortRow) => string | null): GroupInsight[] =>
    groupInsights(shorts.flatMap((s) => (s.score.kind === 'scored' ? [{ group: group(s), ratio: s.score.ratio }] : [])));
  return {
    shorts,
    groups: {
      world: by((s) => s.world),
      hook: by((s) => hookGroup(s.hook)),
      length: by((s) => lengthGroup(s.duration_sec)),
      time: by((s) => timeGroup(Date.parse(s.published_at))),
    },
  };
}

export function insights(now = Date.now()): Insights {
  const youtube = db.prepare(
    `SELECT v.id, v.title, v.published_at, v.thumbnail, v.duration_sec, st.avg_view_pct, st.views AS a_views, st.engaged_views,
            (SELECT views FROM video_snapshots WHERE video_id = v.id ORDER BY day DESC LIMIT 1) AS views
     FROM videos v LEFT JOIN yt_video_stats st ON st.video_id = v.id
     WHERE v.privacy = 'public' ORDER BY v.published_at DESC LIMIT 100`,
  ).all().map((r): Base => {
    const id = str(r.id, 'video id');
    const duration = num(r.duration_sec);
    const plays = num(r.a_views);
    const engaged = num(r.engaged_views);
    return {
      id, title: str(r.title, 'title'), url: `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`, thumbnail: optStr(r.thumbnail),
      published_at: str(r.published_at, 'published_at'), duration_sec: duration, views: num(r.views),
      avg_pct: num(r.avg_view_pct), engaged_pct: plays && engaged !== null ? (engaged / plays) * 100 : null,
      retention: duration ? summarizeRetention(retentionCurve(id), duration) : null, avg_sec: null, skip_pct: null,
    };
  });
  const instagram = db.prepare(
    `SELECT m.id, m.caption, m.posted_at, m.thumbnail, m.permalink, s.views, s.avg_watch_ms, s.skip_rate,
            (SELECT p.duration_sec FROM post_targets t JOIN posts p ON p.id = t.post_id WHERE t.platform = 'instagram' AND t.remote_id = m.id) AS duration_sec
     FROM ig_media m JOIN ig_media_snapshots s ON s.media_id = m.id AND s.day = (SELECT MAX(day) FROM ig_media_snapshots WHERE media_id = m.id)
     WHERE m.product_type = 'REELS' ORDER BY m.posted_at DESC LIMIT 100`,
  ).all().map((r): Base => {
    const watch = num(r.avg_watch_ms);
    return {
      id: str(r.id, 'media id'), title: (optStr(r.caption) ?? '').split('\n')[0]?.trim() || '(no caption)', url: optStr(r.permalink), thumbnail: optStr(r.thumbnail),
      published_at: new Date(str(r.posted_at, 'posted_at')).toISOString(), duration_sec: num(r.duration_sec), views: r.views === null ? null : int(r.views),
      avg_pct: null, engaged_pct: null, retention: null, avg_sec: watch === null ? null : watch / 1000, skip_pct: num(r.skip_rate),
    };
  });
  return { youtube: build('youtube', youtube, now), instagram: build('instagram', instagram, now) };
}
