import { unseenComments } from './comments.ts';
import { db, localDay } from './db.ts';
import { FB_FINAL_AFTER_DAYS } from './facebook.ts';
import { int, str } from './json.ts';
import { IG_FINAL_AFTER_DAYS } from './instagram.ts';
import { openProblems } from './livecheck.ts';
import { estimateRecentViews, ptDay } from './performance.ts';
import { loadPoints } from './samples.ts';
import { ANALYTICS_FINAL_AFTER_DAYS } from './sync.ts';
import { tiktokDaily, tiktokEnabled } from './tiktok.ts';

const HISTORY_DAYS = 90;

/** Everything the dashboard renders, for all channels, in one payload. Column names are passed through as-is. */
export function dashboard(): Record<string, unknown> {
  const channels = db
    .prepare(
      `SELECT c.id, c.title, c.handle, c.thumbnail, c.last_synced_at, c.last_error,
              s.subscribers, s.views AS total_views, s.videos AS video_count, s.day AS snapshot_day
       FROM channels c
       LEFT JOIN channel_snapshots s
         ON s.channel_id = c.id AND s.day = (SELECT MAX(day) FROM channel_snapshots WHERE channel_id = c.id)
       ORDER BY c.added_at`,
    )
    .all();

  const since = localDay(-HISTORY_DAYS);
  const dailyStmt = db.prepare(
    `SELECT day, views, minutes_watched, avg_view_duration, subs_gained, subs_lost, likes, comments, shares
     FROM daily_metrics WHERE channel_id = ? AND day >= ? ORDER BY day`,
  );
  const snapshotStmt = db.prepare(
    'SELECT day, subscribers, views FROM channel_snapshots WHERE channel_id = ? AND day >= ? ORDER BY day',
  );
  // Views gained over ~7 days: latest snapshot minus the newest snapshot at least 7 days older
  // (or the oldest one we have, flagged by tracked_since).
  const videoStmt = db.prepare(
    `SELECT v.id, v.title, v.published_at, v.thumbnail, s.views, s.likes, s.comments, s.day AS snapshot_day,
            (SELECT MIN(day) FROM video_snapshots WHERE video_id = v.id) AS tracked_since,
            s.views - COALESCE(
              (SELECT views FROM video_snapshots o WHERE o.video_id = v.id AND o.day <= date(s.day, '-7 days') ORDER BY o.day DESC LIMIT 1),
              (SELECT views FROM video_snapshots o WHERE o.video_id = v.id ORDER BY o.day LIMIT 1)
            ) AS views_gained
     FROM videos v
     JOIN video_snapshots s ON s.video_id = v.id AND s.day = (SELECT MAX(day) FROM video_snapshots WHERE video_id = v.id)
     WHERE v.channel_id = ? AND COALESCE(v.privacy, 'public') = 'public'
     ORDER BY v.published_at DESC LIMIT 50`,
  );
  const lastAnalyticsStmt = db.prepare('SELECT MAX(day) AS day FROM daily_metrics WHERE channel_id = ?');
  const historyStmt = db.prepare(
    "SELECT id, published_at FROM videos WHERE channel_id = ? AND COALESCE(privacy, 'public') = 'public'",
  );
  const points = loadPoints('youtube');
  const estimated = (id: string): { day: string; views: number }[] => {
    const videos = historyStmt.all(id).map((r) => ({
      publishedAt: Date.parse(str(r.published_at, 'published_at')), points: points.get(str(r.id, 'video id')) ?? [],
    }));
    const last = lastAnalyticsStmt.get(id)?.day;
    return estimateRecentViews(videos, typeof last === 'string' ? last : ptDay(-ANALYTICS_FINAL_AFTER_DAYS), Date.now());
  };
  const alertStmt = db.prepare(
    'SELECT id, kind, ref, message, created_at, seen FROM alerts WHERE channel_id = ? ORDER BY ref DESC, id DESC LIMIT 50',
  );

  return {
    problems: openProblems(),
    unseen_comments: unseenComments(),
    final_through: ptDay(-ANALYTICS_FINAL_AFTER_DAYS),
    ig_final_through: localDay(-IG_FINAL_AFTER_DAYS),
    instagram: instagramAccounts(since),
    fb_final_through: ptDay(-FB_FINAL_AFTER_DAYS),
    facebook: facebookPages(since),
    tiktok_enabled: tiktokEnabled(),
    tiktok: tiktokAccounts(since),
    channels: channels.map((c) => {
      const id = str(c.id, 'channel id');
      return {
        ...c,
        daily: dailyStmt.all(id, since),
        estimated: estimated(id),
        snapshots: snapshotStmt.all(id, since),
        videos: videoStmt.all(id),
        alerts: alertStmt.all(id),
      };
    }),
  };
}

function instagramAccounts(since: string): Record<string, unknown>[] {
  const accounts = db
    .prepare(
      `SELECT a.id, a.username, a.name, a.account_type, a.picture, a.last_synced_at, a.last_error,
              s.followers, s.follows, s.media_count, s.day AS snapshot_day
       FROM ig_accounts a
       LEFT JOIN ig_snapshots s
         ON s.account_id = a.id AND s.day = (SELECT MAX(day) FROM ig_snapshots WHERE account_id = a.id)
       ORDER BY a.added_at`,
    )
    .all();
  const dailyStmt = db.prepare(
    `SELECT day, views, reach, accounts_engaged, total_interactions, likes, comments, shares, saves, profile_links_taps
     FROM ig_daily WHERE account_id = ? AND day >= ? ORDER BY day`,
  );
  const snapshotStmt = db.prepare('SELECT day, followers FROM ig_snapshots WHERE account_id = ? AND day >= ? ORDER BY day');
  const mediaStmt = db.prepare(
    `SELECT m.id, m.caption, m.media_type, m.product_type, m.permalink, m.thumbnail, m.posted_at,
            s.likes, s.comments, s.views, s.reach, s.saves, s.shares
     FROM ig_media m
     JOIN ig_media_snapshots s ON s.media_id = m.id AND s.day = (SELECT MAX(day) FROM ig_media_snapshots WHERE media_id = m.id)
     WHERE m.account_id = ?
     ORDER BY m.posted_at DESC LIMIT 25`,
  );
  const alertStmt = db.prepare(
    'SELECT id, kind, ref, message, created_at, seen FROM ig_alerts WHERE account_id = ? ORDER BY ref DESC, id DESC LIMIT 50',
  );
  return accounts.map((a) => {
    const id = str(a.id, 'ig id');
    return { ...a, daily: dailyStmt.all(id, since), snapshots: snapshotStmt.all(id, since), media: mediaStmt.all(id), alerts: alertStmt.all(id) };
  });
}

function facebookPages(since: string): Record<string, unknown>[] {
  const pages = db
    .prepare(
      `SELECT p.id, p.name, p.category, p.picture, p.ig_account_id, p.last_synced_at, p.last_error,
              s.followers, s.fans, s.day AS snapshot_day
       FROM fb_pages p
       LEFT JOIN fb_snapshots s ON s.page_id = p.id AND s.day = (SELECT MAX(day) FROM fb_snapshots WHERE page_id = p.id)
       ORDER BY p.added_at`,
    )
    .all();
  const dailyStmt = db.prepare('SELECT day, metric, value FROM fb_daily WHERE page_id = ? AND day >= ? ORDER BY day');
  const snapshotStmt = db.prepare('SELECT day, followers FROM fb_snapshots WHERE page_id = ? AND day >= ? AND followers IS NOT NULL ORDER BY day');
  const postStmt = db.prepare(
    `SELECT p.id, p.message, p.permalink, p.picture, p.created_at, s.reactions, s.comments, s.shares
     FROM fb_posts p
     JOIN fb_post_snapshots s ON s.post_id = p.id AND s.day = (SELECT MAX(day) FROM fb_post_snapshots WHERE post_id = p.id)
     WHERE p.page_id = ? ORDER BY p.created_at DESC LIMIT 25`,
  );
  const alertStmt = db.prepare('SELECT id, kind, ref, message, created_at, seen FROM fb_alerts WHERE page_id = ? ORDER BY ref DESC, id DESC LIMIT 50');
  return pages.map((p) => {
    const id = str(p.id, 'page id');
    // Pivot long-format metrics into one object per day; `metrics` lists which ones Meta returned.
    const days = new Map<string, Record<string, string | number>>();
    const metrics = new Set<string>();
    for (const r of dailyStmt.all(id, since)) {
      const day = str(r.day, 'day');
      const metric = str(r.metric, 'metric');
      const row = days.get(day) ?? { day };
      row[metric] = int(r.value);
      days.set(day, row);
      metrics.add(metric);
    }
    return { ...p, metrics: [...metrics], daily: [...days.values()], snapshots: snapshotStmt.all(id, since), posts: postStmt.all(id), alerts: alertStmt.all(id) };
  });
}

function tiktokAccounts(since: string): Record<string, unknown>[] {
  const accounts = db
    .prepare(
      `SELECT a.id, a.display_name, a.username, a.avatar, a.last_synced_at, a.last_error,
              s.followers, s.following, s.likes, s.videos AS video_count, s.day AS snapshot_day
       FROM tt_accounts a
       LEFT JOIN tt_snapshots s ON s.account_id = a.id AND s.day = (SELECT MAX(day) FROM tt_snapshots WHERE account_id = a.id)
       ORDER BY a.added_at`,
    )
    .all();
  const snapshotStmt = db.prepare('SELECT day, followers FROM tt_snapshots WHERE account_id = ? AND day >= ? AND followers IS NOT NULL ORDER BY day');
  const videoStmt = db.prepare(
    `SELECT v.id, v.title, v.cover, v.share_url, v.duration, v.created_at, s.views, s.likes, s.comments, s.shares, s.day AS snapshot_day,
            (SELECT MIN(day) FROM tt_video_snapshots WHERE video_id = v.id) AS tracked_since,
            s.views - COALESCE(
              (SELECT views FROM tt_video_snapshots o WHERE o.video_id = v.id AND o.day <= date(s.day, '-7 days') ORDER BY o.day DESC LIMIT 1),
              (SELECT views FROM tt_video_snapshots o WHERE o.video_id = v.id ORDER BY o.day LIMIT 1)
            ) AS views_gained
     FROM tt_videos v
     JOIN tt_video_snapshots s ON s.video_id = v.id AND s.day = (SELECT MAX(day) FROM tt_video_snapshots WHERE video_id = v.id)
     WHERE v.account_id = ? ORDER BY v.created_at DESC LIMIT 40`,
  );
  const alertStmt = db.prepare('SELECT id, kind, ref, message, created_at, seen FROM tt_alerts WHERE account_id = ? ORDER BY ref DESC, id DESC LIMIT 50');
  return accounts.map((a) => {
    const id = str(a.id, 'open_id');
    return {
      ...a,
      daily: tiktokDaily(id).filter((d) => d.day >= since),
      snapshots: snapshotStmt.all(id, since),
      videos: videoStmt.all(id),
      alerts: alertStmt.all(id),
    };
  });
}

export function markTtAlertsSeen(accountId: string): void {
  db.prepare('UPDATE tt_alerts SET seen = 1 WHERE account_id = ?').run(accountId);
}

export function removeTtAccount(accountId: string): boolean {
  return db.prepare('DELETE FROM tt_accounts WHERE id = ?').run(accountId).changes > 0;
}

export function markFbAlertsSeen(pageId: string): void {
  db.prepare('UPDATE fb_alerts SET seen = 1 WHERE page_id = ?').run(pageId);
}

export function removeFbPage(pageId: string): boolean {
  return db.prepare('DELETE FROM fb_pages WHERE id = ?').run(pageId).changes > 0;
}

export function markIgAlertsSeen(accountId: string): void {
  db.prepare('UPDATE ig_alerts SET seen = 1 WHERE account_id = ?').run(accountId);
}

export function removeIgAccount(accountId: string): boolean {
  return db.prepare('DELETE FROM ig_accounts WHERE id = ?').run(accountId).changes > 0;
}

export function markAlertsSeen(channelId: string): void {
  db.prepare('UPDATE alerts SET seen = 1 WHERE channel_id = ?').run(channelId);
}

export function removeChannel(channelId: string): boolean {
  return db.prepare('DELETE FROM channels WHERE id = ?').run(channelId).changes > 0;
}
