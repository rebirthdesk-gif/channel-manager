// Phase 2: Instagram professional accounts. Auth is a token generated in the Meta App Dashboard and pasted in.
// Two token kinds exist: Instagram-login tokens (IGAA…, graph.instagram.com, refreshed daily) and the
// Facebook-style tokens newer "Unified login" apps generate (EAA…, graph.facebook.com). The Instagram
// endpoints used here (profile fields, /insights, /media) are the same on both hosts.
import { detectAlerts, type DayStats } from './alerts.ts';
import { db, localDay } from './db.ts';
import { saveSample } from './samples.ts';
import { describeError, int, isRecord, optStr, parseInsights, rec, records, str } from './json.ts';

const IG_API = 'https://graph.instagram.com/v27.0';
const FB_API = 'https://graph.facebook.com/v27.0';
const isFacebookToken = (token: string): boolean => token.startsWith('EAA');
const ACCOUNT_METRICS = [
  'views', 'reach', 'accounts_engaged', 'total_interactions',
  'likes', 'comments', 'shares', 'saves', 'profile_links_taps',
] as const;
type AccountMetric = (typeof ACCOUNT_METRICS)[number];

const BACKFILL_DAYS = 30; // account insights are kept by Meta for 90 days; 30 keeps the first sync quick
const RECHECK_DAYS = 3; // insights can lag up to 48h, so the last few days are re-fetched every sync
export const IG_FINAL_AFTER_DAYS = 3;
const MEDIA_LIMIT = 25;
const TOKEN_ERROR = 190; // Graph API: invalid or expired access token

export class InstagramApiError extends Error {
  code: number;
  constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
}

function idOf(u: unknown, what: string): string {
  return typeof u === 'number' ? String(u) : str(u, what);
}

async function call(url: string): Promise<Record<string, unknown>> {
  const res = await fetch(url);
  const json: unknown = await res.json();
  if (!res.ok || !isRecord(json) || 'error' in json) {
    throw new InstagramApiError(`Instagram API ${res.status}: ${describeError(json)}`, int(rec(rec(json).error).code, -1));
  }
  return json;
}

const get = (path: string, params: Record<string, string>, token: string): Promise<Record<string, unknown>> =>
  call(`${isFacebookToken(token) ? FB_API : IG_API}${path}?${new URLSearchParams({ ...params, access_token: token })}`);

const isTokenError = (err: unknown): boolean => err instanceof InstagramApiError && err.code === TOKEN_ERROR;

/** A Facebook-style token doesn't say which Instagram account it is for; find it via linked Pages, else ask. */
async function resolveFacebookAccount(token: string, hint: string | null): Promise<string> {
  if (hint) return hint;
  try {
    const j = await get('/me/accounts', { fields: 'instagram_business_account' }, token);
    for (const page of records(j.data)) {
      const ig = rec(page.instagram_business_account).id;
      if (ig !== undefined) return idOf(ig, 'instagram_business_account.id');
    }
  } catch (err) {
    if (isTokenError(err)) throw err;
  }
  throw new Error(
    'This is a Facebook-style token (EAA…), so the app also needs your Instagram account ID: the number shown under your username on the Meta “Generate access tokens” page. Enter it in the second field and connect again.',
  );
}

export type IgProfile = {
  id: string;
  username: string;
  name: string | null;
  accountType: string | null;
  picture: string | null;
  followers: number;
  follows: number;
  mediaCount: number;
};

export async function fetchProfile(token: string, accountId: string | null): Promise<IgProfile> {
  const facebook = isFacebookToken(token);
  const j = facebook
    ? await get(`/${await resolveFacebookAccount(token, accountId)}`, {
      fields: 'id,username,name,profile_picture_url,followers_count,follows_count,media_count',
    }, token)
    : await get('/me', {
      fields: 'user_id,username,name,account_type,profile_picture_url,followers_count,follows_count,media_count',
    }, token);
  return {
    id: idOf(facebook ? j.id : j.user_id, 'account id'),
    username: str(j.username, 'username'),
    name: optStr(j.name),
    accountType: optStr(j.account_type),
    picture: optStr(j.profile_picture_url),
    followers: int(j.followers_count, 0),
    follows: int(j.follows_count, 0),
    mediaCount: int(j.media_count, 0),
  };
}

async function refreshToken(token: string): Promise<string> {
  const j = await call(`https://graph.instagram.com/refresh_access_token?${new URLSearchParams({ grant_type: 'ig_refresh_token', access_token: token })}`);
  return str(j.access_token, 'access_token');
}

async function dayTotals(token: string, id: string, day: string, metrics: readonly string[]): Promise<Map<string, number>> {
  const since = Math.floor(new Date(`${day}T00:00:00`).getTime() / 1000);
  return parseInsights(await get(`/${id}/insights`, {
    metric: metrics.join(','),
    period: 'day',
    metric_type: 'total_value',
    since: String(since),
    until: String(since + 86_400),
  }, token));
}

/** Meta rejects the whole request if one metric is unsupported for an account; find the ones that work. */
async function probeMetrics(token: string, id: string, day: string): Promise<AccountMetric[]> {
  const ok: AccountMetric[] = [];
  for (const m of ACCOUNT_METRICS) {
    try {
      await dayTotals(token, id, day, [m]);
      ok.push(m);
    } catch (err) {
      if (isTokenError(err)) throw err;
    }
  }
  return ok;
}

type IgMedia = {
  id: string;
  caption: string | null;
  mediaType: string;
  productType: string | null;
  permalink: string | null;
  thumbnail: string | null;
  postedAt: string;
  likes: number;
  comments: number;
  insights: Map<string, number>;
  skipRate: number | null;
};

/** One insight value without rounding: skip rates come with a decimal. */
function rawInsight(json: unknown, name: string): number | null {
  const m = records(rec(json).data).find((x) => x.name === name);
  const value = rec(m?.total_value).value ?? records(m?.values)[0]?.value;
  return typeof value === 'number' ? value : null;
}

/** Current views of one post, or null when Meta has none to report. */
export async function fetchMediaViews(token: string, id: string): Promise<number | null> {
  return rawInsight(await get(`/${id}/insights`, { metric: 'views' }, token), 'views');
}

async function fetchMedia(token: string, id: string): Promise<IgMedia[]> {
  const j = await get(`/${id}/media`, {
    fields: 'id,caption,media_type,media_product_type,permalink,thumbnail_url,media_url,timestamp,like_count,comments_count',
    limit: String(MEDIA_LIMIT),
  }, token);
  const media: IgMedia[] = [];
  for (const m of records(j.data)) {
    const mediaType = str(m.media_type, 'media_type');
    const item: IgMedia = {
      id: idOf(m.id, 'media id'),
      caption: optStr(m.caption),
      mediaType,
      productType: optStr(m.media_product_type),
      permalink: optStr(m.permalink),
      thumbnail: mediaType === 'VIDEO' ? optStr(m.thumbnail_url) : optStr(m.media_url) ?? optStr(m.thumbnail_url),
      postedAt: str(m.timestamp, 'timestamp'),
      likes: int(m.like_count, 0),
      comments: int(m.comments_count, 0),
      insights: new Map(),
      skipRate: null,
    };
    // Per-post insights; some media types reject some metrics, so fall back to a smaller set, then none.
    const reel = item.productType === 'REELS' ? ['views,reach,saved,shares,ig_reels_avg_watch_time,reels_skip_rate'] : [];
    for (const metrics of [...reel, 'views,reach,saved,shares', 'reach,saved,shares']) {
      try {
        const answer = await get(`/${item.id}/insights`, { metric: metrics }, token);
        item.insights = parseInsights(answer);
        item.skipRate = rawInsight(answer, 'reels_skip_rate');
        break;
      } catch (err) {
        if (isTokenError(err)) throw err;
      }
    }
    media.push(item);
  }
  return media;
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

/** Validates a pasted token and stores the account. Returns the username. */
export async function connectInstagram(rawToken: string, rawAccountId = ''): Promise<string> {
  const token = rawToken.trim();
  const accountId = rawAccountId.trim();
  if (!/^[\w-]{20,}$/.test(token)) throw new Error('That does not look like an Instagram access token.');
  if (accountId && !/^\d{5,25}$/.test(accountId)) throw new Error('The Instagram account ID should be digits only, like 17841400000000000.');
  const p = await fetchProfile(token, accountId || null);
  db.prepare(
    `INSERT INTO ig_accounts (id, username, name, account_type, picture, access_token) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET username = excluded.username, name = excluded.name, account_type = excluded.account_type,
       picture = excluded.picture, access_token = excluded.access_token, token_refreshed_at = datetime('now'), last_error = NULL`,
  ).run(p.id, p.username, p.name, p.accountType, p.picture, token);
  return p.username;
}

/** Returns a warning when the sync only partly worked (e.g. no insights permission), else null. */
async function syncAccount(id: string, storedToken: string, refreshedAt: string): Promise<string | null> {
  let token = storedToken;
  // Instagram-login tokens can be refreshed once they are 24h old; refreshing daily keeps a rolling 60-day expiry.
  // Facebook-style dashboard tokens have no app-secret-free refresh; Meta issues them long-lived or non-expiring.
  if (!isFacebookToken(token) && Date.now() - new Date(`${refreshedAt.replace(' ', 'T')}Z`).getTime() > 24 * 3_600_000) {
    token = await refreshToken(token);
    db.prepare("UPDATE ig_accounts SET access_token = ?, token_refreshed_at = datetime('now') WHERE id = ?").run(token, id);
  }

  const today = localDay();
  const profile = await fetchProfile(token, id);
  if (profile.id !== id) throw new Error(`Token now belongs to @${profile.username}. Reconnect this account.`);

  const have = new Set(
    db.prepare('SELECT day FROM ig_daily WHERE account_id = ? AND day >= ?').all(id, localDay(-BACKFILL_DAYS)).map((r) => str(r.day, 'day')),
  );
  const days: string[] = [];
  for (let i = BACKFILL_DAYS; i >= 1; i--) {
    const d = localDay(-i);
    if (i <= RECHECK_DAYS || !have.has(d)) days.push(d);
  }

  let metrics: readonly AccountMetric[] = ACCOUNT_METRICS;
  let warning: string | null = null;
  const daily = new Map<string, Map<string, number>>();
  for (const d of days) {
    try {
      daily.set(d, await dayTotals(token, id, d, metrics));
    } catch (err) {
      if (isTokenError(err)) throw err;
      if (metrics !== ACCOUNT_METRICS) {
        // Metrics are already narrowed, so this is a one-day failure: skip it (it is not saved, so the next sync refetches it).
        warning ??= `Some days were skipped (${err instanceof Error ? err.message : String(err)}). They are fetched again on the next sync.`;
        continue;
      }
      metrics = await probeMetrics(token, id, d);
      if (metrics.length === 0) {
        // No insights at all (usually a missing permission): still save followers and posts below.
        const detail = err instanceof Error ? err.message : String(err);
        warning = isFacebookToken(token)
          ? `Followers and posts synced, but Meta refused insights (${detail}). Add the instagram_manage_insights permission to your Meta app's Unified login configuration, generate a new token and reconnect.`
          : `Followers and posts synced, but Meta refused insights (${detail}). Check that the token includes instagram_business_manage_insights.`;
        break;
      }
      daily.set(d, await dayTotals(token, id, d, metrics));
    }
  }
  const media = await fetchMedia(token, id);

  transaction(() => {
    db.prepare('UPDATE ig_accounts SET username = ?, name = ?, account_type = ?, picture = ? WHERE id = ?').run(
      profile.username, profile.name, profile.accountType, profile.picture, id,
    );
    db.prepare('INSERT OR REPLACE INTO ig_snapshots (account_id, day, followers, follows, media_count) VALUES (?, ?, ?, ?, ?)').run(
      id, today, profile.followers, profile.follows, profile.mediaCount,
    );

    const upsertDay = db.prepare(
      `INSERT OR REPLACE INTO ig_daily (account_id, day, ${ACCOUNT_METRICS.join(', ')})
       VALUES (?, ?, ${ACCOUNT_METRICS.map(() => '?').join(', ')})`,
    );
    // An empty answer for a day is not saved: an all-NULL row would block re-fetching it and chart as 0.
    for (const [d, totals] of daily) if (totals.size) upsertDay.run(id, d, ...ACCOUNT_METRICS.map((m) => totals.get(m) ?? null));

    const upsertMedia = db.prepare(
      `INSERT INTO ig_media (id, account_id, caption, media_type, product_type, permalink, thumbnail, posted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET caption = excluded.caption, permalink = excluded.permalink, thumbnail = excluded.thumbnail`,
    );
    const snapMedia = db.prepare(
      'INSERT OR REPLACE INTO ig_media_snapshots (media_id, day, likes, comments, views, reach, saves, shares, avg_watch_ms, skip_rate) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    for (const m of media) {
      upsertMedia.run(m.id, id, m.caption, m.mediaType, m.productType, m.permalink, m.thumbnail, m.postedAt);
      snapMedia.run(m.id, today, m.likes, m.comments, m.insights.get('views') ?? null, m.insights.get('reach') ?? null,
        m.insights.get('saved') ?? null, m.insights.get('shares') ?? null, m.insights.get('ig_reels_avg_watch_time') ?? null, m.skipRate);
      const views = m.insights.get('views');
      if (views !== undefined) saveSample('instagram', m.id, views);
    }

    for (const a of igAlerts(id)) {
      db.prepare('INSERT OR IGNORE INTO ig_alerts (account_id, kind, ref, message) VALUES (?, ?, ?, ?)').run(id, a.kind, a.ref, a.message);
    }
  });
  return warning;
}

/** Spikes/drops on views (or reach when views is unavailable) and daily follower losses from snapshots. */
function igAlerts(id: string): ReturnType<typeof detectAlerts> {
  const rows = db
    .prepare('SELECT day, views, reach FROM ig_daily WHERE account_id = ? AND day <= ? ORDER BY day DESC LIMIT 60')
    .all(id, localDay(-IG_FINAL_AFTER_DAYS))
    .reverse();
  const useViews = rows.some((r) => r.views !== null);
  const followers = new Map(
    db.prepare('SELECT day, followers FROM ig_snapshots WHERE account_id = ?').all(id).map((r) => [str(r.day, 'day'), int(r.followers)]),
  );
  const days: DayStats[] = rows.map((r) => {
    const day = str(r.day, 'day');
    const prev = new Date(`${day}T00:00:00`);
    prev.setDate(prev.getDate() - 1);
    const before = followers.get(prev.toLocaleDateString('en-CA'));
    const after = followers.get(day);
    const diff = before !== undefined && after !== undefined ? after - before : 0;
    return { day, views: int(useViews ? r.views : r.reach, 0), subsGained: Math.max(diff, 0), subsLost: Math.max(-diff, 0) };
  });
  return detectAlerts(days, 7, { metric: useViews ? 'Views' : 'Reach', audience: 'follower' });
}

export async function syncInstagram(): Promise<{ synced: number; failed: number }> {
  const result = { synced: 0, failed: 0 };
  for (const row of db.prepare('SELECT id, access_token, token_refreshed_at FROM ig_accounts').all()) {
    const id = str(row.id, 'ig id');
    try {
      const warning = await syncAccount(id, str(row.access_token, 'token'), str(row.token_refreshed_at, 'refreshed_at'));
      db.prepare("UPDATE ig_accounts SET last_synced_at = datetime('now'), last_error = ? WHERE id = ?").run(warning, id);
      result.synced++;
    } catch (err) {
      const message = isTokenError(err)
        ? 'Instagram token expired or was revoked. Generate a new token in the Meta App Dashboard and reconnect.'
        : err instanceof Error ? err.message : String(err);
      db.prepare('UPDATE ig_accounts SET last_error = ? WHERE id = ?').run(message, id);
      console.error(`[sync] instagram ${id}: ${message}`);
      result.failed++;
    }
  }
  return result;
}
