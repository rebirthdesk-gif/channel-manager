// TikTok via Login Kit for Desktop (localhost redirect + PKCE with HEX SHA-256) and the Display API.
// Access tokens last 2h, refresh tokens 180 days and rotate on every refresh, so the newest is always stored.
import { createHash, randomBytes } from 'node:crypto';
import { detectAlerts, viewGainsFromSnapshots, type DayStats } from './alerts.ts';
import { db, localDay } from './db.ts';
import { env } from './env.ts';
import { int, isRecord, optStr, rec, records, str } from './json.ts';

const AUTH_URL = 'https://www.tiktok.com/v2/auth/authorize/';
const TOKEN_URL = 'https://open.tiktokapis.com/v2/oauth/token/';
const API = 'https://open.tiktokapis.com/v2';
// video.publish (phase 3) lets Channel Manager post videos you approve; existing connections must reconnect once.
const SCOPES = ['user.info.basic', 'user.info.profile', 'user.info.stats', 'video.list', 'video.publish', 'video.upload'];
const redirectUri = `${env.baseUrl}/tiktok/callback/`;
const VIDEO_PAGES = 2; // 20 per page -> latest 40 public videos

export const tiktokEnabled = (): boolean => env.tiktokClientKey !== null && env.tiktokClientSecret !== null;

function credentials(): { key: string; secret: string } {
  if (!env.tiktokClientKey || !env.tiktokClientSecret) throw new Error('TikTok is not configured. Add TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET to .env (see docs/SETUP.md).');
  return { key: env.tiktokClientKey, secret: env.tiktokClientSecret };
}

class TikTokApiError extends Error {
  tokenProblem: boolean;
  constructor(message: string, tokenProblem: boolean) {
    super(message);
    this.tokenProblem = tokenProblem;
  }
}

// ---------- OAuth ----------

const VERIFIER_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
const pending = new Map<string, { verifier: string; expires: number }>(); // state -> PKCE verifier

export function tiktokAuthUrl(): string {
  const { key } = credentials();
  const verifier = [...randomBytes(64)].map((b) => VERIFIER_CHARS[b % VERIFIER_CHARS.length]).join('');
  const state = randomBytes(16).toString('hex');
  pending.set(state, { verifier, expires: Date.now() + 10 * 60_000 });
  const params = new URLSearchParams({
    client_key: key,
    response_type: 'code',
    scope: SCOPES.join(','),
    redirect_uri: redirectUri,
    state,
    // TikTok desktop requires HEX-encoded SHA-256 (not base64url as in standard PKCE).
    code_challenge: createHash('sha256').update(verifier).digest('hex'),
    code_challenge_method: 'S256',
  });
  return `${AUTH_URL}?${params}`;
}

type Tokens = { openId: string; accessToken: string; accessExpiresAt: number; refreshToken: string; refreshExpiresAt: number };

async function tokenRequest(body: Record<string, string>): Promise<Tokens> {
  const { key, secret } = credentials();
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_key: key, client_secret: secret, ...body }),
  });
  const json: unknown = await res.json();
  if (!res.ok || !isRecord(json) || typeof json.access_token !== 'string') {
    const j = rec(json);
    const reason = `${optStr(j.error) ?? res.status} ${optStr(j.error_description) ?? ''}`.trim();
    throw new TikTokApiError(`TikTok sign-in failed: ${reason}`, body.grant_type === 'refresh_token');
  }
  const now = Date.now();
  return {
    openId: str(json.open_id, 'open_id'),
    accessToken: json.access_token,
    accessExpiresAt: now + (int(json.expires_in, 7200) - 120) * 1000,
    refreshToken: str(json.refresh_token, 'refresh_token'),
    refreshExpiresAt: now + int(json.refresh_expires_in, 15_552_000) * 1000,
  };
}

async function api(path: string, token: string, init?: { method: 'POST'; body: unknown }): Promise<Record<string, unknown>> {
  const res = await fetch(`${API}${path}`, {
    method: init?.method ?? 'GET',
    headers: { Authorization: `Bearer ${token}`, ...(init ? { 'Content-Type': 'application/json' } : {}) },
    ...(init ? { body: JSON.stringify(init.body) } : {}),
  });
  const json: unknown = await res.json();
  const err = rec(rec(json).error);
  const code = optStr(err.code) ?? 'unknown';
  if (!res.ok || code !== 'ok') {
    throw new TikTokApiError(`TikTok API ${res.status}: ${code} ${optStr(err.message) ?? ''}`.trim(), code === 'access_token_invalid' || res.status === 401);
  }
  return rec(rec(json).data);
}

type Profile = { displayName: string; username: string | null; avatar: string | null; followers: number | null; following: number | null; likes: number | null; videos: number | null };

async function fetchProfile(token: string): Promise<Profile> {
  const u = rec((await api(`/user/info/?fields=${['open_id', 'avatar_url', 'display_name', 'username', 'follower_count', 'following_count', 'likes_count', 'video_count'].join(',')}`, token)).user);
  const count = (v: unknown): number | null => (v === undefined || v === null ? null : int(v, 0));
  return {
    displayName: optStr(u.display_name) ?? 'TikTok account',
    username: optStr(u.username),
    avatar: optStr(u.avatar_url),
    followers: count(u.follower_count),
    following: count(u.following_count),
    likes: count(u.likes_count),
    videos: count(u.video_count),
  };
}

/** Finishes the Login Kit redirect. Returns the display name. */
export async function finishTikTokLogin(code: string, state: string): Promise<string> {
  const p = pending.get(state);
  pending.delete(state);
  if (!p || p.expires < Date.now()) throw new Error('Invalid or expired TikTok sign-in attempt. Try again.');
  const t = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: p.verifier });
  const profile = await fetchProfile(t.accessToken);
  db.prepare(
    `INSERT INTO tt_accounts (id, display_name, username, avatar, access_token, access_expires_at, refresh_token, refresh_expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET display_name = excluded.display_name, username = excluded.username, avatar = excluded.avatar,
       access_token = excluded.access_token, access_expires_at = excluded.access_expires_at,
       refresh_token = excluded.refresh_token, refresh_expires_at = excluded.refresh_expires_at, last_error = NULL`,
  ).run(t.openId, profile.displayName, profile.username, profile.avatar, t.accessToken, t.accessExpiresAt, t.refreshToken, t.refreshExpiresAt);
  return profile.displayName;
}

/** A valid access token for posting, refreshing (and storing the rotated refresh token) when needed. */
export async function tiktokAccessToken(id: string): Promise<string> {
  const row = db.prepare('SELECT access_token, access_expires_at, refresh_token, refresh_expires_at FROM tt_accounts WHERE id = ?').get(id);
  if (!row) throw new Error(`No connected TikTok account ${id}.`);
  if (int(row.access_expires_at) > Date.now()) return str(row.access_token, 'access token');
  if (int(row.refresh_expires_at) <= Date.now()) throw new Error('TikTok sign-in expired (180 days). Reconnect TikTok.');
  const t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: str(row.refresh_token, 'refresh token') });
  db.prepare('UPDATE tt_accounts SET access_token = ?, access_expires_at = ?, refresh_token = ?, refresh_expires_at = ? WHERE id = ?')
    .run(t.accessToken, t.accessExpiresAt, t.refreshToken, t.refreshExpiresAt, id);
  return t.accessToken;
}

// ---------- Sync ----------

type Video = { id: string; title: string | null; cover: string | null; shareUrl: string | null; duration: number | null; createdAt: string; views: number; likes: number; comments: number; shares: number };

async function fetchVideos(token: string): Promise<Video[]> {
  const fields = 'id,title,video_description,cover_image_url,share_url,duration,create_time,view_count,like_count,comment_count,share_count';
  const videos: Video[] = [];
  let cursor: number | null = null;
  for (let page = 0; page < VIDEO_PAGES; page++) {
    const data = await api(`/video/list/?fields=${fields}`, token, { method: 'POST', body: { max_count: 20, ...(cursor === null ? {} : { cursor }) } });
    for (const v of records(data.videos)) {
      videos.push({
        id: str(v.id, 'video id'),
        title: optStr(v.title) || optStr(v.video_description),
        cover: optStr(v.cover_image_url),
        shareUrl: optStr(v.share_url),
        duration: v.duration === undefined ? null : int(v.duration, 0),
        createdAt: new Date(int(v.create_time, 0) * 1000).toISOString(),
        views: int(v.view_count, 0),
        likes: int(v.like_count, 0),
        comments: int(v.comment_count, 0),
        shares: int(v.share_count, 0),
      });
    }
    if (data.has_more !== true) break;
    cursor = int(data.cursor, 0);
  }
  return videos;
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

/** Daily view gains (from per-video snapshots) and follower changes (from profile snapshots). */
export function tiktokDaily(accountId: string): { day: string; views: number; span: number; followers: number | null; followerChange: number | null }[] {
  const rows = db
    .prepare(
      `SELECT s.video_id AS video, s.day, s.views FROM tt_video_snapshots s JOIN tt_videos v ON v.id = s.video_id
       WHERE v.account_id = ? AND s.day >= ?`,
    )
    .all(accountId, localDay(-91))
    .map((r) => ({ video: str(r.video, 'video'), day: str(r.day, 'day'), views: int(r.views) }));
  const followers = new Map(
    db.prepare('SELECT day, followers FROM tt_snapshots WHERE account_id = ? AND followers IS NOT NULL').all(accountId)
      .map((r) => [str(r.day, 'day'), int(r.followers)]),
  );
  const followerDays = [...followers.keys()].sort();
  return viewGainsFromSnapshots(rows).map((g) => {
    const f = followers.get(g.day) ?? null;
    const prevDay = followerDays.filter((d) => d < g.day).at(-1);
    const prev = prevDay ? followers.get(prevDay) : undefined;
    return { ...g, followers: f, followerChange: f !== null && prev !== undefined ? f - prev : null };
  });
}

function tiktokAlerts(accountId: string): ReturnType<typeof detectAlerts> {
  // Only single-day gaps are comparable day to day.
  const days: DayStats[] = tiktokDaily(accountId)
    .filter((d) => d.span === 1)
    .map((d) => ({ day: d.day, views: d.views, subsGained: Math.max(d.followerChange ?? 0, 0), subsLost: Math.max(-(d.followerChange ?? 0), 0) }));
  return detectAlerts(days, 7, { metric: 'Views', audience: 'follower' });
}

async function syncAccount(row: Record<string, unknown>): Promise<void> {
  const id = str(row.id, 'open_id');
  let token = str(row.access_token, 'access token');
  if (int(row.access_expires_at) <= Date.now()) {
    if (int(row.refresh_expires_at) <= Date.now()) throw new TikTokApiError('TikTok sign-in expired (180 days).', true);
    const t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: str(row.refresh_token, 'refresh token') });
    token = t.accessToken;
    db.prepare('UPDATE tt_accounts SET access_token = ?, access_expires_at = ?, refresh_token = ?, refresh_expires_at = ? WHERE id = ?')
      .run(t.accessToken, t.accessExpiresAt, t.refreshToken, t.refreshExpiresAt, id);
  }
  const today = localDay();
  const profile = await fetchProfile(token);
  const videos = await fetchVideos(token);

  transaction(() => {
    db.prepare('UPDATE tt_accounts SET display_name = ?, username = ?, avatar = ? WHERE id = ?').run(profile.displayName, profile.username, profile.avatar, id);
    db.prepare('INSERT OR REPLACE INTO tt_snapshots (account_id, day, followers, following, likes, videos) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, today, profile.followers, profile.following, profile.likes, profile.videos);
    const upsertVideo = db.prepare(
      `INSERT INTO tt_videos (id, account_id, title, cover, share_url, duration, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET title = excluded.title, cover = excluded.cover, share_url = excluded.share_url`,
    );
    const snapVideo = db.prepare('INSERT OR REPLACE INTO tt_video_snapshots (video_id, day, views, likes, comments, shares) VALUES (?, ?, ?, ?, ?, ?)');
    for (const v of videos) {
      upsertVideo.run(v.id, id, v.title, v.cover, v.shareUrl, v.duration, v.createdAt);
      snapVideo.run(v.id, today, v.views, v.likes, v.comments, v.shares);
    }
    const insertAlert = db.prepare('INSERT OR IGNORE INTO tt_alerts (account_id, kind, ref, message) VALUES (?, ?, ?, ?)');
    for (const a of tiktokAlerts(id)) insertAlert.run(id, a.kind, a.ref, a.message);
  });
}

export async function syncTikTok(): Promise<{ synced: number; failed: number }> {
  const result = { synced: 0, failed: 0 };
  if (!tiktokEnabled()) return result;
  for (const row of db.prepare('SELECT * FROM tt_accounts').all()) {
    const id = str(row.id, 'open_id');
    try {
      await syncAccount(row);
      db.prepare("UPDATE tt_accounts SET last_synced_at = datetime('now'), last_error = NULL WHERE id = ?").run(id);
      result.synced++;
    } catch (err) {
      const text = err instanceof TikTokApiError && err.tokenProblem
        ? 'TikTok access expired or was revoked. Reconnect with + Add account → Connect TikTok.'
        : err instanceof Error ? err.message : String(err);
      db.prepare('UPDATE tt_accounts SET last_error = ? WHERE id = ?').run(text, id);
      console.error(`[sync] tiktok ${id}: ${text}`);
      result.failed++;
    }
  }
  return result;
}
