// Hourly view counts for recent videos, so videos can be compared at the same age. Daily snapshots are too coarse for that.
import { db } from './db.ts';
import { accessTokenFor } from './google.ts';
import { fetchMediaViews } from './instagram.ts';
import { int, str } from './json.ts';
import { DAY_MS, type Point } from './performance.ts';
import { fetchVideos } from './youtube.ts';

export type SamplePlatform = 'youtube' | 'instagram';
const TRACK_DAYS = 8; // one more than the oldest checkpoint in performance.ts

export function saveSample(platform: SamplePlatform, id: string, views: number, at = Date.now()): void {
  db.prepare('INSERT OR REPLACE INTO view_samples (platform, video_id, at, views) VALUES (?, ?, ?, ?)').run(platform, id, at, views);
}

/** Timed samples per video, plus old daily snapshots for days without one (assumed just after local midnight, when the daily sync runs). */
export function loadPoints(platform: SamplePlatform): Map<string, Point[]> {
  const out = new Map<string, Point[]>();
  const sampledDays = new Set<string>();
  const add = (id: string, p: Point): void => {
    const list = out.get(id);
    if (list) list.push(p);
    else out.set(id, [p]);
  };
  for (const r of db.prepare('SELECT video_id, at, views FROM view_samples WHERE platform = ? ORDER BY at').all(platform)) {
    const id = str(r.video_id, 'video id');
    const at = int(r.at);
    sampledDays.add(`${id} ${new Date(at).toLocaleDateString('en-CA')}`);
    add(id, { at, views: int(r.views), exact: true });
  }
  const daily = platform === 'youtube'
    ? 'SELECT video_id AS id, day, views FROM video_snapshots'
    : 'SELECT media_id AS id, day, views FROM ig_media_snapshots WHERE views IS NOT NULL';
  for (const r of db.prepare(daily).all()) {
    const id = str(r.id, 'video id');
    const day = str(r.day, 'day');
    if (!sampledDays.has(`${id} ${day}`)) add(id, { at: new Date(`${day}T00:30:00`).getTime(), views: int(r.views), exact: false });
  }
  return out;
}

/** Saves the current views of recently published videos. One account failing does not stop the others. */
export async function sampleRecent(): Promise<void> {
  const since = Date.now() - TRACK_DAYS * DAY_MS;
  const recent = (iso: unknown): boolean => {
    const t = Date.parse(str(iso, 'published'));
    return t >= since && t <= Date.now();
  };
  const report = (what: string) => (err: unknown): void => console.error(`[sample] ${what}:`, err instanceof Error ? err.message : err);
  for (const c of db.prepare('SELECT id, refresh_token FROM channels').all()) {
    const ids = db.prepare('SELECT id, published_at FROM videos WHERE channel_id = ? ORDER BY published_at DESC LIMIT 50').all(str(c.id, 'channel id'))
      .filter((r) => recent(r.published_at)).map((r) => str(r.id, 'video id'));
    if (ids.length === 0) continue;
    await accessTokenFor(str(c.refresh_token, 'refresh token')).then((token) => fetchVideos(token, ids)).then((videos) => {
      for (const v of videos) if (v.privacy === 'public') saveSample('youtube', v.id, v.views);
    }).catch(report('youtube'));
  }
  for (const a of db.prepare('SELECT id, access_token FROM ig_accounts').all()) {
    try {
      for (const r of db.prepare('SELECT id, posted_at FROM ig_media WHERE account_id = ? ORDER BY posted_at DESC LIMIT 25').all(str(a.id, 'ig id'))) {
        if (!recent(r.posted_at)) continue;
        const id = str(r.id, 'media id');
        await fetchMediaViews(str(a.access_token, 'token'), id).then((views) => {
          if (views !== null) saveSample('instagram', id, views);
        }).catch(report(`instagram ${id}`));
      }
    } catch (err) {
      report('instagram')(err);
    }
  }
}
