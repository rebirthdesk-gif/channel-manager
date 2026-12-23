// Comment inbox: reads new comments from YouTube, Instagram and Facebook. Read only; replies happen on the platform.
import { db } from './db.ts';
import { accessTokenFor } from './google.ts';
import { describeError, isRecord, optStr, rec, records, str } from './json.ts';
import { notify } from './notify.ts';
import { parseSqliteUtc } from './schedule.ts';

export type CommentPlatform = 'youtube' | 'instagram' | 'facebook';
export type Comment = {
  id: string; parentId: string | null; post: string; postTitle: string | null; author: string | null; text: string;
  createdAt: string; url: string | null; mine: boolean;
};
/** `complete` lists the posts whose comments were all returned, so ones missing from the answer were deleted; 'all' covers every post. */
export type Fetched = { comments: Comment[]; complete: 'all' | string[] };

const LABEL: Record<CommentPlatform, string> = { youtube: 'YouTube', instagram: 'Instagram', facebook: 'Facebook' };
const GRAPH = 'https://graph.facebook.com/v27.0';
const iso = (u: unknown): string => new Date(str(u, 'comment time')).toISOString();
const firstLine = (s: string | null): string | null => s?.split('\n')[0]?.trim() || null;
const hasMore = (edge: unknown): boolean => rec(rec(edge).paging).next !== undefined;

/** commentThreads.list answer. Titles are filled in from our own video table. */
export function parseYouTube(json: unknown, channelId: string): Fetched {
  const comments: Comment[] = [];
  let truncated = rec(json).nextPageToken !== undefined;
  for (const thread of records(rec(json).items)) {
    const top = rec(rec(thread.snippet).topLevelComment);
    const post = optStr(rec(thread.snippet).videoId);
    if (!post) continue; // a comment on the channel page, not on a video
    const replies = records(rec(thread.replies).comments);
    if (Number(rec(thread.snippet).totalReplyCount ?? 0) > replies.length) truncated = true;
    for (const c of [top, ...replies]) {
      const s = rec(c.snippet);
      const id = str(c.id, 'comment id');
      comments.push({
        id, parentId: c === top ? null : str(top.id, 'comment id'), post, postTitle: null, author: optStr(s.authorDisplayName),
        text: optStr(s.textDisplay) ?? '', createdAt: iso(s.publishedAt),
        url: `https://www.youtube.com/watch?v=${encodeURIComponent(post)}&lc=${encodeURIComponent(id)}`, mine: rec(s.authorChannelId).value === channelId,
      });
    }
  }
  return { comments, complete: truncated ? [] : 'all' };
}

/** YouTube includes only a few replies per thread; this swaps in the newest 100 where some were left out. */
export async function fillReplies(json: unknown, load: (parentId: string) => Promise<unknown>): Promise<unknown> {
  const items = await Promise.all(records(rec(json).items).map(async (t) => {
    const total = Number(rec(t.snippet).totalReplyCount ?? 0);
    if (total <= records(rec(t.replies).comments).length) return t;
    return { ...t, replies: { comments: records(rec(await load(str(rec(rec(t.snippet).topLevelComment).id, 'comment id'))).items) } };
  }));
  return { ...rec(json), items };
}

/** GET /{ig-user}/media with nested comments. Meta leaves out usernames unless the token may manage comments, and returns `user` only for your own. */
export function parseInstagram(json: unknown, username: string): Fetched {
  const comments: Comment[] = [];
  const complete: string[] = [];
  for (const m of records(rec(json).data)) {
    const post = str(m.id, 'media id');
    let all = !hasMore(m.comments);
    const add = (c: Record<string, unknown>, parentId: string | null): void => {
      const author = optStr(c.username);
      comments.push({
        id: str(c.id, 'comment id'), parentId, post, postTitle: firstLine(optStr(m.caption)), author: author && `@${author}`, text: optStr(c.text) ?? '',
        createdAt: iso(c.timestamp), url: optStr(m.permalink), mine: author === username || c.user !== undefined,
      });
    };
    for (const c of records(rec(m.comments).data)) {
      add(c, null);
      if (hasMore(c.replies)) all = false;
      for (const r of records(rec(c.replies).data)) add(r, str(c.id, 'comment id'));
    }
    if (all) complete.push(post);
  }
  return { comments, complete };
}

/** GET /{page}/posts with nested comments. */
export function parseFacebook(json: unknown, pageId: string): Fetched {
  const comments: Comment[] = [];
  const complete: string[] = [];
  for (const p of records(rec(json).data)) {
    const post = str(p.id, 'post id');
    let all = !hasMore(p.comments);
    const add = (c: Record<string, unknown>, parentId: string | null): void => {
      const from = rec(c.from);
      comments.push({
        id: str(c.id, 'comment id'), parentId, post, postTitle: firstLine(optStr(p.message)), author: optStr(from.name), text: optStr(c.message) ?? '',
        createdAt: iso(c.created_time), url: optStr(c.permalink_url) ?? optStr(p.permalink_url), mine: from.id === pageId,
      });
    };
    for (const c of records(rec(p.comments).data)) {
      add(c, null);
      if (hasMore(c.comments)) all = false;
      for (const r of records(rec(c.comments).data)) add(r, str(c.id, 'comment id'));
    }
    if (all) complete.push(post);
  }
  return { comments, complete };
}

/** Stores a fetch and returns comments worth a notification: new, not yours, and not part of an account's first import. */
export function saveComments(platform: CommentPlatform, accountId: string, f: Fetched): Comment[] {
  const lastOk = parseSqliteUtc(optStr(db.prepare('SELECT last_ok FROM comment_sync WHERE platform = ? AND account_id = ?').get(platform, accountId)?.last_ok) ?? '');
  const known = new Set(db.prepare('SELECT id FROM comments WHERE platform = ? AND account_id = ?').all(platform, accountId).map((r) => str(r.id, 'id')));
  const fresh = f.comments.filter((c) => !known.has(c.id) && !c.mine);
  const upsert = db.prepare(
    `INSERT INTO comments (platform, id, account_id, parent_id, post, post_title, author, text, created_at, url, mine, seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(platform, id) DO UPDATE SET text = excluded.text, author = excluded.author, post_title = excluded.post_title, url = excluded.url, mine = excluded.mine, seen = MAX(seen, excluded.mine)`,
  );
  const returned = new Set(f.comments.map((c) => c.id));
  db.exec('BEGIN');
  try {
    for (const c of f.comments) upsert.run(platform, c.id, accountId, c.parentId, c.post, c.postTitle, c.author, c.text, c.createdAt, c.url, c.mine ? 1 : 0, c.mine ? 1 : 0);
    for (const r of db.prepare('SELECT id, post FROM comments WHERE platform = ? AND account_id = ?').all(platform, accountId)) {
      const gone = !returned.has(str(r.id, 'id')) && (f.complete === 'all' || f.complete.includes(str(r.post, 'post')));
      if (gone) db.prepare('DELETE FROM comments WHERE platform = ? AND id = ?').run(platform, str(r.id, 'id'));
    }
    db.prepare("INSERT OR REPLACE INTO comment_sync (platform, account_id, last_ok, error) VALUES (?, ?, datetime('now'), NULL)").run(platform, accountId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  // Deleting a post can bring an older one into view; its old comments are not news. The day covers platform delays.
  return lastOk === null ? [] : fresh.filter((c) => Date.parse(c.createdAt) > lastOk - 24 * 60 * 60_000);
}

async function getJson(url: string, token: string, platform: CommentPlatform): Promise<unknown> {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  const json: unknown = await res.json();
  if (platform === 'youtube' && res.status === 403 && /insufficient/i.test(describeError(json))) {
    throw new Error('One more permission is needed to show comments. Reconnect with + Add account, then Connect with Google.');
  }
  if (!res.ok || !isRecord(json) || isRecord(json.error)) throw new Error(`Comments failed (${res.status}): ${describeError(json)}`);
  return json;
}

const COMMENT_FIELDS = { ig: 'id,text,username,user,timestamp', fb: 'id,message,from,created_time,permalink_url' };

type Source = { platform: CommentPlatform; id: string; load: () => Promise<Fetched> };

function sources(): Source[] {
  const youtube = db.prepare('SELECT id, refresh_token FROM channels').all().map((r): Source => {
    const id = str(r.id, 'channel id');
    return { platform: 'youtube', id, load: async () => {
      const q = new URLSearchParams({ part: 'snippet,replies', allThreadsRelatedToChannelId: id, maxResults: '100', order: 'time', textFormat: 'plainText' });
      const token = await accessTokenFor(str(r.refresh_token, 'refresh token'));
      const ask = (path: string, query: URLSearchParams): Promise<unknown> => getJson(`https://www.googleapis.com/youtube/v3/${path}?${query}`, token, 'youtube');
      const threads = await ask('commentThreads', q);
      return parseYouTube(await fillReplies(threads, (parentId) => ask('comments', new URLSearchParams({ part: 'snippet', parentId, maxResults: '100', textFormat: 'plainText' }))), id);
    } };
  });
  const instagram = db.prepare('SELECT id, username, access_token FROM ig_accounts').all().map((r): Source => {
    const id = str(r.id, 'ig id');
    const token = str(r.access_token, 'token');
    const host = token.startsWith('EAA') ? GRAPH : 'https://graph.instagram.com/v27.0';
    const q = new URLSearchParams({ limit: '25', fields: `id,caption,permalink,comments.limit(50){${COMMENT_FIELDS.ig},replies.limit(50){${COMMENT_FIELDS.ig}}}` });
    return { platform: 'instagram', id, load: async () => parseInstagram(await getJson(`${host}/${id}/media?${q}`, token, 'instagram'), str(r.username, 'username')) };
  });
  const facebook = db.prepare('SELECT id, access_token FROM fb_pages').all().map((r): Source => {
    const id = str(r.id, 'page id');
    const q = new URLSearchParams({ limit: '25', fields: `id,message,permalink_url,comments.order(reverse_chronological).limit(50){${COMMENT_FIELDS.fb},comments.order(reverse_chronological).limit(50){${COMMENT_FIELDS.fb}}}` });
    return { platform: 'facebook', id, load: async () => parseFacebook(await getJson(`${GRAPH}/${id}/posts?${q}`, str(r.access_token, 'token'), 'facebook'), id) };
  });
  return [...youtube, ...instagram, ...facebook];
}

let running: Promise<void> | null = null;

/** Fetches every account's comments; one failing account does not stop the others. Concurrent callers share a run. */
export function checkComments(): Promise<void> {
  running ??= run().finally(() => { running = null; });
  return running;
}

async function run(): Promise<void> {
  const fresh: { platform: CommentPlatform; comment: Comment }[] = [];
  for (const s of sources()) {
    try {
      for (const comment of saveComments(s.platform, s.id, await s.load())) fresh.push({ platform: s.platform, comment });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      db.prepare('INSERT INTO comment_sync (platform, account_id, error) VALUES (?, ?, ?) ON CONFLICT(platform, account_id) DO UPDATE SET error = excluded.error').run(s.platform, s.id, message);
      console.error(`[comments] ${s.platform}: ${message}`);
    }
  }
  const one = fresh[0];
  if (one) {
    await notify(fresh.length === 1 ? `New comment on ${LABEL[one.platform]}` : `${fresh.length} new comments`,
      `${one.comment.author ? `${one.comment.author}: ` : ''}${one.comment.text}`);
  }
}

// Comments of accounts that were removed from the app stay hidden.
const CONNECTED = 'account_id IN (SELECT id FROM channels UNION SELECT id FROM ig_accounts UNION SELECT id FROM fb_pages)';

export function inbox(): { comments: Record<string, unknown>[]; errors: Record<string, unknown>[] } {
  return {
    comments: db.prepare(
      `SELECT platform, id, parent_id, COALESCE(post_title, (SELECT title FROM videos WHERE id = comments.post)) AS post_title, author, text, created_at, url, mine, seen
       FROM comments WHERE ${CONNECTED} ORDER BY created_at DESC LIMIT 200`,
    ).all(),
    errors: db.prepare(`SELECT platform, error FROM comment_sync WHERE error IS NOT NULL AND ${CONNECTED}`).all(),
  };
}

export function unseenComments(): number {
  return Number(db.prepare(`SELECT COUNT(*) AS n FROM comments WHERE seen = 0 AND ${CONNECTED}`).get()?.n ?? 0);
}

/** Marks only the comments that were on screen, given as "platform:id". */
export function markCommentsSeen(keys: readonly string[]): void {
  const mark = db.prepare("UPDATE comments SET seen = 1 WHERE platform || ':' || id = ?");
  for (const key of keys) mark.run(key);
}
