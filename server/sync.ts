import { detectAlerts } from './alerts.ts';
import { db, localDay } from './db.ts';
import { accessTokenFor, GoogleAuthError } from './google.ts';
import { syncFacebook } from './facebook.ts';
import { syncInstagram } from './instagram.ts';
import { syncTikTok } from './tiktok.ts';
import { int, str } from './json.ts';
import { DAY_MS, ptDay } from './performance.ts';
import { saveSample } from './samples.ts';
import { fetchDailyMetrics, fetchMyChannel, fetchRecentVideos, fetchRetention, fetchVideoStats, type ChannelInfo, type VideoInfo } from './youtube.ts';

const ANALYTICS_HISTORY_DAYS = 120;
/** YouTube Analytics can revise a day for up to ~72h; alerts only look at days older than this. */
export const ANALYTICS_FINAL_AFTER_DAYS = 3;

export function saveChannel(info: ChannelInfo, refreshToken: string): void {
  db.prepare(
    `INSERT INTO channels (id, title, handle, thumbnail, uploads_playlist, refresh_token)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       title = excluded.title, handle = excluded.handle, thumbnail = excluded.thumbnail,
       uploads_playlist = excluded.uploads_playlist, refresh_token = excluded.refresh_token, last_error = NULL`,
  ).run(info.id, info.title, info.handle, info.thumbnail, info.uploadsPlaylist, refreshToken);
}

function transaction(fn: () => void): void {
  db.exec('BEGIN');
  try {
    fn();
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

const RETENTION_PER_SYNC = 15;

/** Watch percentages for every video, and retention curves for those that have none yet or are still settling (refreshed weekly for 5 weeks). */
async function syncRetention(token: string, videos: readonly VideoInfo[]): Promise<void> {
  const live = videos.filter((v) => v.privacy === 'public');
  const oldest = live.map((v) => v.publishedAt).sort()[0];
  if (!oldest) return;
  const start = ptDay(0, Date.parse(oldest));
  const end = ptDay();
  const saveStats = db.prepare('INSERT OR REPLACE INTO yt_video_stats (video_id, views, engaged_views, avg_view_pct) VALUES (?, ?, ?, ?)');
  for (const s of await fetchVideoStats(token, live.map((v) => v.id), start, end)) saveStats.run(s.id, s.views, s.engagedViews, s.avgViewPct);

  const lastFetch = db.prepare("SELECT (julianday('now') - julianday(MAX(fetched_at))) AS days FROM yt_retention WHERE video_id = ?");
  const due = live.filter((v) => {
    const age = (Date.now() - Date.parse(v.publishedAt)) / DAY_MS;
    const days = lastFetch.get(v.id)?.days;
    return age >= ANALYTICS_FINAL_AFTER_DAYS && (typeof days !== 'number' || (age < 35 && days >= 7));
  });
  const savePoint = db.prepare('INSERT OR REPLACE INTO yt_retention (video_id, ratio, watch) VALUES (?, ?, ?)');
  for (const v of due.slice(0, RETENTION_PER_SYNC)) {
    const curve = await fetchRetention(token, v.id, start, end);
    if (curve.length) transaction(() => { for (const p of curve) savePoint.run(v.id, p.ratio, p.watch); });
  }
}

async function syncChannel(channelId: string, refreshToken: string): Promise<void> {
  const token = await accessTokenFor(refreshToken);
  const today = localDay();
  const info = await fetchMyChannel(token);
  if (info.id !== channelId) throw new Error(`Token now returns channel ${info.id}. Reconnect this channel.`);
  const videos = await fetchRecentVideos(token, info.uploadsPlaylist);
  const metrics = await fetchDailyMetrics(token, ptDay(-ANALYTICS_HISTORY_DAYS), ptDay());

  transaction(() => {
    db.prepare('UPDATE channels SET title = ?, handle = ?, thumbnail = ?, uploads_playlist = ? WHERE id = ?').run(
      info.title, info.handle, info.thumbnail, info.uploadsPlaylist, channelId,
    );
    db.prepare('INSERT OR REPLACE INTO channel_snapshots (channel_id, day, subscribers, views, videos) VALUES (?, ?, ?, ?, ?)').run(
      channelId, today, info.subscribers, info.views, info.videos,
    );

    const upsertVideo = db.prepare(
      `INSERT INTO videos (id, channel_id, title, published_at, thumbnail, privacy, duration_sec) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET title = excluded.title, published_at = excluded.published_at, thumbnail = excluded.thumbnail,
         privacy = excluded.privacy, duration_sec = excluded.duration_sec`,
    );
    const snapVideo = db.prepare('INSERT OR REPLACE INTO video_snapshots (video_id, day, views, likes, comments) VALUES (?, ?, ?, ?, ?)');
    for (const v of videos) {
      upsertVideo.run(v.id, channelId, v.title, v.publishedAt, v.thumbnail, v.privacy, v.durationSec);
      snapVideo.run(v.id, today, v.views, v.likes, v.comments);
      if (v.privacy === 'public') saveSample('youtube', v.id, v.views);
    }

    const upsertMetric = db.prepare(
      `INSERT OR REPLACE INTO daily_metrics
       (channel_id, day, views, minutes_watched, avg_view_duration, subs_gained, subs_lost, likes, comments, shares)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const m of metrics) {
      upsertMetric.run(channelId, m.day, m.views, m.minutesWatched, m.avgViewDuration, m.subsGained, m.subsLost, m.likes, m.comments, m.shares);
    }

    const finalDays = db
      .prepare(
        `SELECT day, views, subs_gained, subs_lost FROM daily_metrics
         WHERE channel_id = ? AND day <= ? ORDER BY day DESC LIMIT 60`,
      )
      .all(channelId, ptDay(-ANALYTICS_FINAL_AFTER_DAYS))
      .reverse()
      .map((r) => ({ day: str(r.day, 'day'), views: int(r.views), subsGained: int(r.subs_gained), subsLost: int(r.subs_lost) }));

    const insertAlert = db.prepare('INSERT OR IGNORE INTO alerts (channel_id, kind, ref, message) VALUES (?, ?, ?, ?)');
    for (const a of detectAlerts(finalDays)) insertAlert.run(channelId, a.kind, a.ref, a.message);
  });
  // Extra detail only: a failure here must not mark the whole channel as failed.
  await syncRetention(token, videos).catch((err: unknown) => console.error('[sync] retention:', err instanceof Error ? err.message : err));
}

export type SyncResult = { synced: number; failed: number };

async function runAll(): Promise<SyncResult> {
  const channels = db.prepare('SELECT id, refresh_token FROM channels').all();
  const result: SyncResult = { synced: 0, failed: 0 };
  for (const row of channels) {
    const id = str(row.id, 'channel id');
    try {
      await syncChannel(id, str(row.refresh_token, 'refresh token'));
      db.prepare("UPDATE channels SET last_synced_at = datetime('now'), last_error = NULL WHERE id = ?").run(id);
      result.synced++;
    } catch (err) {
      const message =
        err instanceof GoogleAuthError && err.revoked
          ? 'Access was revoked or expired. Reconnect this channel.'
          : err instanceof Error ? err.message : String(err);
      db.prepare('UPDATE channels SET last_error = ? WHERE id = ?').run(message, id);
      console.error(`[sync] ${id}: ${message}`);
      result.failed++;
    }
  }
  const others = [await syncFacebook(), await syncInstagram(), await syncTikTok()];
  return others.reduce((a, r) => ({ synced: a.synced + r.synced, failed: a.failed + r.failed }), result);
}

let running: Promise<SyncResult> | null = null;

/** Syncs every channel. Concurrent callers share the in-flight run. */
export function syncAll(): Promise<SyncResult> {
  running ??= runAll().finally(() => {
    running = null;
  });
  return running;
}

/** True when any YouTube channel or Instagram account has not synced yet today (local time). */
export function needsSync(): boolean {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM (
         SELECT last_synced_at FROM channels UNION ALL SELECT last_synced_at FROM ig_accounts
         UNION ALL SELECT last_synced_at FROM fb_pages UNION ALL SELECT last_synced_at FROM tt_accounts
       ) WHERE last_synced_at IS NULL OR date(last_synced_at, 'localtime') < ?`,
    )
    .get(localDay());
  return int(row?.n, 0) > 0;
}
