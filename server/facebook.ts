// Facebook Pages (graph.facebook.com). The user pastes a long-lived user token; each Page's own token is
// stored (Page tokens derived from a long-lived user token don't expire). A Page with a linked Instagram
// professional account also hands its token to that Instagram account, which unlocks Instagram insights
// via instagram_manage_insights.
import { detectAlerts, type DayStats } from './alerts.ts';
import { db, localDay } from './db.ts';
import { ptDay } from './performance.ts';
import { describeError, int, isRecord, optStr, parsePageInsights, rec, records, str } from './json.ts';

const API = 'https://graph.facebook.com/v27.0';
// Meta retires Page metrics often (impressions/fans in Nov 2025, more in Jun 2026); unsupported ones are probed out.
const PAGE_METRICS = [
  'page_media_view', 'page_total_media_view_unique', 'page_post_engagements',
  'page_daily_follows_unique', 'page_daily_unfollows_unique', 'page_views_total', 'page_video_views',
] as const;
const BACKFILL_DAYS = 30;
const RECHECK_DAYS = 3;
export const FB_FINAL_AFTER_DAYS = 3;
const POST_LIMIT = 25;
const TOKEN_ERROR = 190;

class FacebookApiError extends Error {
  code: number;
  constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
}

const isTokenError = (err: unknown): boolean => err instanceof FacebookApiError && err.code === TOKEN_ERROR;
const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

async function get(path: string, params: Record<string, string>, token: string): Promise<Record<string, unknown>> {
  const res = await fetch(`${API}${path}?${new URLSearchParams({ ...params, access_token: token })}`);
  const json: unknown = await res.json();
  if (!res.ok || !isRecord(json) || 'error' in json) {
    throw new FacebookApiError(`Facebook API ${res.status}: ${describeError(json)}`, int(rec(rec(json).error).code, -1));
  }
  return json;
}

const idOf = (u: unknown, what: string): string => (typeof u === 'number' ? String(u) : str(u, what));
const unixMidnight = (day: string): number => Math.floor(new Date(`${day}T00:00:00`).getTime() / 1000);

const PAGE_FIELDS = 'id,name,category,access_token,picture{url},instagram_business_account{id,username}';

/**
 * Pages the token can manage. /me/accounts misses Pages a person reaches only through a business portfolio,
 * so this also asks each business for its owned/client Pages, and finally tries an explicit Page ID.
 */
async function findPages(token: string, pageIdHint: string | null): Promise<Record<string, unknown>[]> {
  const tried: string[] = [];
  const direct = records((await get('/me/accounts', { fields: PAGE_FIELDS, limit: '100' }, token)).data);
  if (direct.length) return direct;
  tried.push('your profile (me/accounts): none');

  const ids = new Set<string>(pageIdHint ? [pageIdHint] : []);
  try {
    for (const biz of records((await get('/me/businesses', { fields: 'id,name', limit: '50' }, token)).data)) {
      const bizId = idOf(biz.id, 'business id');
      for (const edge of ['owned_pages', 'client_pages']) {
        try {
          for (const p of records((await get(`/${bizId}/${edge}`, { fields: 'id', limit: '100' }, token)).data)) ids.add(idOf(p.id, 'page id'));
        } catch (err) {
          if (isTokenError(err)) throw err;
        }
      }
    }
    tried.push(`business portfolios: ${ids.size - (pageIdHint ? 1 : 0)} Page(s)`);
  } catch (err) {
    if (isTokenError(err)) throw err;
    tried.push(`business portfolios: not readable (${message(err)})`);
  }

  const found: Record<string, unknown>[] = [];
  for (const id of ids) {
    try {
      const page = await get(`/${id}`, { fields: PAGE_FIELDS }, token);
      if (typeof page.access_token === 'string') found.push(page);
      else tried.push(`Page ${id}: no Page token (you need a role on the Page itself)`);
    } catch (err) {
      if (isTokenError(err)) throw err;
      tried.push(`Page ${id}: ${message(err)}`);
    }
  }
  if (found.length) return found;
  throw new Error(
    `No Pages found for this token (checked ${tried.join('; ')}). Generate the token from a Facebook Login for Business configuration that includes Pages, and tick your Page when Facebook asks. Or enter your Page ID in the second field.`,
  );
}

/** Stores every Page the token manages. Returns the Page names and any linked Instagram usernames. */
export async function connectFacebook(rawToken: string, rawPageId = ''): Promise<{ pages: string[]; instagram: string[] }> {
  const token = rawToken.trim();
  const pageId = rawPageId.trim();
  if (!/^EAA[\w-]{20,}$/.test(token)) throw new Error('That does not look like a Facebook access token (they start with EAA).');
  if (pageId && !/^\d{5,25}$/.test(pageId)) throw new Error('The Page ID should be digits only (find it under your Page → About → Page transparency).');
  const pages = await findPages(token, pageId || null);
  const names: string[] = [];
  const instagram: string[] = [];
  const upsertPage = db.prepare(
    `INSERT INTO fb_pages (id, name, category, picture, access_token, ig_account_id) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, category = excluded.category, picture = excluded.picture,
       access_token = excluded.access_token, ig_account_id = excluded.ig_account_id, last_error = NULL`,
  );
  const upsertIg = db.prepare(
    `INSERT INTO ig_accounts (id, username, access_token) VALUES (?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET access_token = excluded.access_token, token_refreshed_at = datetime('now'), last_error = NULL`,
  );
  for (const p of pages) {
    const id = idOf(p.id, 'page id');
    const name = str(p.name, 'page name');
    const pageToken = str(p.access_token, 'page access_token');
    const ig = rec(p.instagram_business_account);
    const igId = ig.id === undefined ? null : idOf(ig.id, 'instagram id');
    upsertPage.run(id, name, optStr(p.category), optStr(rec(rec(p.picture).data).url), pageToken, igId);
    names.push(name);
    if (igId) {
      const username = optStr(ig.username) ?? 'instagram';
      upsertIg.run(igId, username, pageToken);
      instagram.push(username);
    }
  }
  return { pages: names, instagram };
}

/** Insights over [since, today) for the given metrics; on a rejected batch, probes metric by metric. */
async function fetchInsights(id: string, token: string, since: string): Promise<{ rows: ReturnType<typeof parsePageInsights>; warning: string | null }> {
  const params = (metrics: readonly string[]): Record<string, string> => ({
    metric: metrics.join(','), period: 'day', since: String(unixMidnight(since)), until: String(unixMidnight(localDay())),
  });
  try {
    return { rows: parsePageInsights(await get(`/${id}/insights`, params(PAGE_METRICS), token)), warning: null };
  } catch (batchErr) {
    if (isTokenError(batchErr)) throw batchErr;
    const rows: ReturnType<typeof parsePageInsights> = [];
    for (const m of PAGE_METRICS) {
      try {
        rows.push(...parsePageInsights(await get(`/${id}/insights`, params([m]), token)));
      } catch (err) {
        if (isTokenError(err)) throw err;
      }
    }
    const warning = rows.length ? null : `Meta refused Page insights (${message(batchErr)}). Make sure the token includes read_insights and pages_read_engagement.`;
    return { rows, warning };
  }
}

type Post = { id: string; message: string | null; permalink: string | null; picture: string | null; createdAt: string; reactions: number; comments: number; shares: number };

async function fetchPosts(id: string, token: string): Promise<Post[]> {
  const j = await get(`/${id}/posts`, {
    fields: 'id,message,created_time,permalink_url,full_picture,shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)',
    limit: String(POST_LIMIT),
  }, token);
  return records(j.data).map((p) => ({
    id: idOf(p.id, 'post id'),
    message: optStr(p.message),
    permalink: optStr(p.permalink_url),
    picture: optStr(p.full_picture),
    createdAt: str(p.created_time, 'created_time'),
    reactions: int(rec(rec(p.reactions).summary).total_count, 0),
    comments: int(rec(rec(p.comments).summary).total_count, 0),
    shares: int(rec(p.shares).count, 0),
  }));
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

/** Returns a warning when the sync only partly worked, else null. */
async function syncPage(id: string, token: string): Promise<string | null> {
  const today = localDay();
  const page = await get(`/${id}`, { fields: 'name,category,followers_count,fan_count,picture{url}' }, token);

  const have = new Set(
    db.prepare('SELECT DISTINCT day FROM fb_daily WHERE page_id = ? AND day >= ?').all(id, localDay(-BACKFILL_DAYS)).map((r) => str(r.day, 'day')),
  );
  let since = localDay(-RECHECK_DAYS);
  for (let i = BACKFILL_DAYS; i > RECHECK_DAYS; i--) {
    if (!have.has(localDay(-i))) {
      since = localDay(-i);
      break;
    }
  }
  const warnings: string[] = [];
  const insights = await fetchInsights(id, token, since);
  if (insights.warning) warnings.push(insights.warning);

  let posts: Post[] = [];
  try {
    posts = await fetchPosts(id, token);
  } catch (err) {
    if (isTokenError(err)) throw err;
    warnings.push(`Posts unavailable (${message(err)}).`);
  }

  transaction(() => {
    db.prepare('UPDATE fb_pages SET name = ?, category = ?, picture = ? WHERE id = ?').run(
      str(page.name, 'page name'), optStr(page.category), optStr(rec(rec(page.picture).data).url), id,
    );
    db.prepare('INSERT OR REPLACE INTO fb_snapshots (page_id, day, followers, fans) VALUES (?, ?, ?, ?)').run(
      id, today, page.followers_count === undefined ? null : int(page.followers_count, 0), page.fan_count === undefined ? null : int(page.fan_count, 0),
    );
    const upsertDaily = db.prepare('INSERT OR REPLACE INTO fb_daily (page_id, day, metric, value) VALUES (?, ?, ?, ?)');
    for (const r of insights.rows) if (r.day < today) upsertDaily.run(id, r.day, r.metric, r.value);

    const upsertPost = db.prepare(
      `INSERT INTO fb_posts (id, page_id, message, permalink, picture, created_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET message = excluded.message, permalink = excluded.permalink, picture = excluded.picture`,
    );
    const snapPost = db.prepare('INSERT OR REPLACE INTO fb_post_snapshots (post_id, day, reactions, comments, shares) VALUES (?, ?, ?, ?, ?)');
    for (const p of posts) {
      upsertPost.run(p.id, id, p.message, p.permalink, p.picture, p.createdAt);
      snapPost.run(p.id, today, p.reactions, p.comments, p.shares);
    }

    const insertAlert = db.prepare('INSERT OR IGNORE INTO fb_alerts (page_id, kind, ref, message) VALUES (?, ?, ?, ?)');
    for (const a of pageAlerts(id)) insertAlert.run(id, a.kind, a.ref, a.message);
  });
  return warnings.length ? warnings.join(' ') : null;
}

/** Spikes/drops on views and net follower loss, from finalized days. */
function pageAlerts(id: string): ReturnType<typeof detectAlerts> {
  const byDay = new Map<string, Map<string, number>>();
  for (const r of db.prepare('SELECT day, metric, value FROM fb_daily WHERE page_id = ? AND day <= ? AND day >= ?').all(id, ptDay(-FB_FINAL_AFTER_DAYS), ptDay(-90))) {
    const day = str(r.day, 'day');
    const m = byDay.get(day) ?? new Map<string, number>();
    m.set(str(r.metric, 'metric'), int(r.value));
    byDay.set(day, m);
  }
  const days = [...byDay.keys()].sort();
  const viewMetric = days.some((d) => byDay.get(d)?.has('page_media_view')) ? 'page_media_view' : 'page_post_engagements';
  const stats: DayStats[] = days.map((day) => {
    const m = byDay.get(day) ?? new Map<string, number>();
    return { day, views: m.get(viewMetric) ?? 0, subsGained: m.get('page_daily_follows_unique') ?? 0, subsLost: m.get('page_daily_unfollows_unique') ?? 0 };
  });
  return detectAlerts(stats, 7, { metric: viewMetric === 'page_media_view' ? 'Views' : 'Engagement', audience: 'follower' });
}

export async function syncFacebook(): Promise<{ synced: number; failed: number }> {
  const result = { synced: 0, failed: 0 };
  for (const row of db.prepare('SELECT id, access_token FROM fb_pages').all()) {
    const id = str(row.id, 'page id');
    try {
      const warning = await syncPage(id, str(row.access_token, 'token'));
      db.prepare("UPDATE fb_pages SET last_synced_at = datetime('now'), last_error = ? WHERE id = ?").run(warning, id);
      result.synced++;
    } catch (err) {
      const text = isTokenError(err)
        ? 'Facebook token expired or was revoked. Generate a new long-lived token and reconnect.'
        : message(err);
      db.prepare('UPDATE fb_pages SET last_error = ? WHERE id = ?').run(text, id);
      console.error(`[sync] facebook ${id}: ${text}`);
      result.failed++;
    }
  }
  return result;
}
