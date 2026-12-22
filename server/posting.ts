// Publishing core: drafts, approval, a one-at-a-time worker, and video probing.
// Nothing is uploaded until a person approves a draft (POST /api/posts/:id/approve).
import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { extname, isAbsolute } from 'node:path';
import { db } from './db.ts';
import { int, isArray, isRecord, optStr, rec, records, str } from './json.ts';
import { checkPost, type Warning } from './preflight.ts';
import { NO_TIKTOK_OPTIONS, PUBLISHERS, type Platform, type PublishContext, type TikTokOptions } from './publishers.ts';
import { autoRetryDue, parseSqliteUtc, usesNativeSchedule } from './schedule.ts';

export const PRIVACY: Record<Platform, readonly string[]> = {
  youtube: ['private', 'unlisted', 'public'],
  instagram: ['public'], // Instagram has no private posts via the API
  facebook: ['public', 'draft'],
  // DRAFT sends the video to the TikTok inbox (works before the app is audited); the rest are Direct Post.
  tiktok: ['DRAFT', 'SELF_ONLY', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'PUBLIC_TO_EVERYONE'],
};
const ACCOUNT_TABLE: Record<Platform, string> = { youtube: 'channels', instagram: 'ig_accounts', facebook: 'fb_pages', tiktok: 'tt_accounts' };
const isPlatform = (u: unknown): u is Platform => typeof u === 'string' && u in PRIVACY;

type Probe = { sizeBytes: number; durationSec: number | null; width: number | null; height: number | null };

/** Size from the filesystem; duration and resolution from ffprobe when it is installed. */
export async function probeVideo(path: string): Promise<Probe> {
  const { size } = await stat(path);
  const json = await new Promise<unknown>((resolve) => {
    execFile('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path], { timeout: 20_000 }, (err, out) => {
      if (err) return resolve(null);
      try {
        resolve(JSON.parse(out));
      } catch {
        resolve(null);
      }
    });
  });
  const video = records(rec(json).streams).find((s) => s.codec_type === 'video');
  const duration = Number(optStr(rec(rec(json).format).duration));
  return {
    sizeBytes: size,
    durationSec: Number.isFinite(duration) ? duration : null,
    width: video ? int(video.width, 0) || null : null,
    height: video ? int(video.height, 0) || null : null,
  };
}

/**
 * TikTok Direct Post choices. Comments, duets and stitches stay off unless switched on. Disclosing
 * commercial content means picking "your brand", "branded content" or both, and branded content can't be "Only me".
 */
export function tiktokOptions(t: Record<string, unknown>, privacy: string): TikTokOptions {
  const on = (k: string): boolean => t[k] === true;
  const o = { allowComment: on('allow_comment'), allowDuet: on('allow_duet'), allowStitch: on('allow_stitch'), brandOrganic: on('brand_organic'), brandedContent: on('branded_content') };
  if (on('disclose_content') && !o.brandOrganic && !o.brandedContent) throw new Error('TikTok: you turned on content disclosure, so choose "Your brand", "Branded content" or both.');
  if (o.brandedContent && privacy === 'SELF_ONLY') throw new Error('TikTok: branded content can\'t be posted as "Only me". Choose another privacy.');
  return o;
}

/** Validates a draft request (from the UI or from Claude) and stores it. Returns the post id. */
export async function createDraft(body: unknown): Promise<number> {
  if (!isRecord(body)) throw new Error('Expected a JSON object.');
  const videoPath = str(body.video_path, 'video_path').trim();
  if (!isAbsolute(videoPath)) throw new Error('video_path must be an absolute path on this PC.');
  if (!['.mp4', '.mov'].includes(extname(videoPath).toLowerCase())) throw new Error('Only .mp4 and .mov videos are supported.');
  const title = str(body.title, 'title').trim();
  if (!title || title.length > 100) throw new Error('title is required and must be at most 100 characters.');
  const description = optStr(body.description)?.trim() ?? '';
  if (description.length > 5000) throw new Error('description must be at most 5000 characters.');
  const tags = isArray(body.tags) ? body.tags.filter((t): t is string => typeof t === 'string').map((t) => t.trim()).filter(Boolean).slice(0, 30) : [];
  const scheduledAt = optStr(body.scheduled_at);
  if (scheduledAt !== null && (Number.isNaN(Date.parse(scheduledAt)) || Date.parse(scheduledAt) < Date.now())) {
    throw new Error('scheduled_at must be a future ISO date-time, or omitted to publish right after approval.');
  }
  const targets = records(body.targets).map((t) => {
    if (!isPlatform(t.platform)) throw new Error(`Unknown platform ${JSON.stringify(t.platform)}.`);
    const accountId = str(t.account_id, 'account_id');
    const exists = db.prepare(`SELECT 1 FROM ${ACCOUNT_TABLE[t.platform]} WHERE id = ?`).get(accountId);
    if (!exists) throw new Error(`No connected ${t.platform} account with id ${accountId}.`);
    // TikTok's posting rules forbid a default privacy: it must be chosen explicitly. YouTube defaults to private.
    if (t.platform === 'tiktok' && optStr(t.privacy) === null) throw new Error('privacy is required for TikTok (no default allowed). Until your TikTok app is audited only SELF_ONLY works.');
    const privacy = optStr(t.privacy) ?? (t.platform === 'youtube' ? 'private' : 'public');
    if (!PRIVACY[t.platform].includes(privacy)) throw new Error(`privacy for ${t.platform} must be one of ${PRIVACY[t.platform].join(', ')}.`);
    const options = t.platform === 'tiktok' && privacy !== 'DRAFT' ? tiktokOptions(t, privacy) : null;
    return { platform: t.platform, accountId, privacy, options };
  });
  if (targets.length === 0) throw new Error('targets must list at least one account.');

  const probe = await probeVideo(videoPath).catch(() => {
    throw new Error(`Cannot read the video at ${videoPath}.`);
  });
  db.exec('BEGIN');
  try {
    const { lastInsertRowid } = db.prepare(
      `INSERT INTO posts (video_path, title, description, tags, scheduled_at, size_bytes, duration_sec, width, height)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(videoPath, title, description, JSON.stringify(tags), scheduledAt ? new Date(scheduledAt).toISOString() : null,
      probe.sizeBytes, probe.durationSec, probe.width, probe.height);
    const postId = Number(lastInsertRowid);
    const addTarget = db.prepare('INSERT INTO post_targets (post_id, platform, account_id, privacy, options) VALUES (?, ?, ?, ?, ?)');
    for (const t of targets) addTarget.run(postId, t.platform, t.accountId, t.privacy, t.options ? JSON.stringify(t.options) : null);
    db.exec('COMMIT');
    return postId;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export type Approval = { ok: true; warnings: Warning[] } | { ok: false; error: string; warnings: Warning[] };

/** Approval is the human step: only approved posts are ever uploaded. A missing file or a duplicate needs `force`. */
export async function approvePost(id: number, force = false): Promise<Approval> {
  const warnings = await checkPost(id);
  const blocks = warnings.filter((w) => w.level === 'block');
  if (blocks.length && !force) return { ok: false, error: `Not approved. ${blocks.map((w) => w.message).join(' ')}`, warnings };
  const changed = db.prepare("UPDATE posts SET approved_at = datetime('now') WHERE id = ? AND approved_at IS NULL").run(id).changes > 0;
  if (changed) db.prepare("UPDATE post_targets SET status = 'waiting', updated_at = datetime('now') WHERE post_id = ? AND status = 'draft'").run(id);
  return changed ? { ok: true, warnings } : { ok: false, error: 'This post does not exist or was already approved.', warnings };
}

/**
 * Failed targets that are certainly not live. Instagram stores its upload container as remote_id before publishing, so
 * an Instagram upload or processing error is safe to retry despite the id; a failed media_publish is not.
 */
const NOT_LIVE = "(remote_id IS NULL OR (platform = 'instagram' AND error LIKE 'Instagram%' AND error NOT LIKE 'Instagram publish%'))";

/** Retry failed targets of an approved post, except any that may already be live (avoids duplicate posts). */
export function retryPost(id: number): number {
  return Number(db.prepare(`UPDATE post_targets SET status = 'waiting', error = NULL, attempts = 0, updated_at = datetime('now') WHERE post_id = ? AND status = 'failed' AND ${NOT_LIVE}`).run(id).changes);
}

/** Only drafts can be deleted; anything already approved may be live on a platform. */
export function deleteDraft(id: number): boolean {
  return db.prepare('DELETE FROM posts WHERE id = ? AND approved_at IS NULL').run(id).changes > 0;
}

export async function listPosts(): Promise<Record<string, unknown>[]> {
  const targets = db.prepare('SELECT id, platform, account_id, privacy, options, status, remote_id, url, error, attempts, updated_at FROM post_targets WHERE post_id = ? ORDER BY id');
  return Promise.all(db.prepare('SELECT * FROM posts ORDER BY id DESC LIMIT 100').all().map(async (p) => ({
    ...p,
    warnings: await checkPost(int(p.id)),
    tags: JSON.parse(str(p.tags, 'tags')),
    targets: targets.all(int(p.id)),
  })));
}

/** What Claude and the UI can post to: every connected account, with allowed privacy values. */
export function postTargets(): { platform: Platform; account_id: string; name: string; privacy: readonly string[] }[] {
  const rows = (sql: string) => db.prepare(sql).all().map((r) => ({ id: str(r.id, 'id'), name: str(r.name, 'name') }));
  return [
    ...rows('SELECT id, title AS name FROM channels').map((r) => ({ platform: 'youtube' as const, account_id: r.id, name: r.name, privacy: PRIVACY.youtube })),
    ...rows('SELECT id, username AS name FROM ig_accounts').map((r) => ({ platform: 'instagram' as const, account_id: r.id, name: `@${r.name}`, privacy: PRIVACY.instagram })),
    ...rows('SELECT id, name FROM fb_pages').map((r) => ({ platform: 'facebook' as const, account_id: r.id, name: r.name, privacy: PRIVACY.facebook })),
    ...rows('SELECT id, display_name AS name FROM tt_accounts').map((r) => ({ platform: 'tiktok' as const, account_id: r.id, name: r.name, privacy: PRIVACY.tiktok })),
  ];
}

/** Target counts per status, for GET /api/health. */
export function queueStats(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of db.prepare('SELECT status, COUNT(*) AS n FROM post_targets GROUP BY status').all()) out[str(r.status, 'status')] = int(r.n, 0);
  return out;
}

// ---------- worker ----------

function parseTikTokOptions(u: unknown): Partial<TikTokOptions> {
  if (typeof u !== 'string' || u === '') return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(u);
  } catch {
    return {};
  }
  if (!isRecord(parsed)) return {};
  const out: Partial<TikTokOptions> = {};
  if (typeof parsed.allowComment === 'boolean') out.allowComment = parsed.allowComment;
  if (typeof parsed.allowDuet === 'boolean') out.allowDuet = parsed.allowDuet;
  if (typeof parsed.allowStitch === 'boolean') out.allowStitch = parsed.allowStitch;
  if (typeof parsed.brandOrganic === 'boolean') out.brandOrganic = parsed.brandOrganic;
  if (typeof parsed.brandedContent === 'boolean') out.brandedContent = parsed.brandedContent;
  return out;
}

/** Failed Instagram targets try again by themselves (see autoRetryDue); a human Retry is the last resort. Returns how many. */
export function requeueFailed(now: number): number {
  let n = 0;
  for (const f of db.prepare(`SELECT id, platform, error, attempts, updated_at FROM post_targets WHERE status = 'failed' AND attempts > 0 AND ${NOT_LIVE}`).all()) {
    const failedAt = parseSqliteUtc(str(f.updated_at, 'updated_at'));
    if (failedAt !== null && autoRetryDue(str(f.platform, 'platform'), optStr(f.error), int(f.attempts, 0), failedAt, now)) {
      db.prepare("UPDATE post_targets SET status = 'waiting', error = NULL, updated_at = datetime('now') WHERE id = ?").run(int(f.id));
      console.log(`[post] target ${int(f.id)} (${str(f.platform, 'platform')}) re-queued automatically after: ${optStr(f.error)}`);
      n++;
    }
  }
  return n;
}

let working = false;

/** Publishes the next due target. One at a time keeps uploads and rate limits simple. */
async function workOnce(): Promise<void> {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  // A natively scheduled target goes live on the platform at its time; mirror that here.
  db.prepare(
    `UPDATE post_targets SET status = 'published', updated_at = datetime('now')
     WHERE status = 'scheduled' AND post_id IN (SELECT id FROM posts WHERE scheduled_at <= ?)`,
  ).run(nowIso);
  requeueFailed(now);
  // Due now, or early when the platform will hold the video until scheduled_at (see schedule.ts).
  const next = db.prepare(
    `SELECT t.id, t.platform, t.account_id, t.privacy, t.options, p.id AS post_id, p.video_path, p.title, p.description, p.tags, p.size_bytes, p.duration_sec, p.scheduled_at
     FROM post_targets t JOIN posts p ON p.id = t.post_id
     WHERE t.status = 'waiting' AND p.approved_at IS NOT NULL
     ORDER BY COALESCE(p.scheduled_at, ''), t.id`,
  ).all().find((r) => {
    const at = optStr(r.scheduled_at);
    return at === null || at <= nowIso || usesNativeSchedule(str(r.platform, 'platform'), str(r.privacy, 'privacy'), at, now);
  });
  if (!next) return;
  const scheduledAt = optStr(next.scheduled_at);
  const publishAt = scheduledAt !== null && scheduledAt > nowIso ? scheduledAt : null;
  const targetId = int(next.id);
  const setStatus = (status: string, extra: { remoteId?: string; url?: string; error?: string } = {}): void => {
    db.prepare("UPDATE post_targets SET status = ?, remote_id = COALESCE(?, remote_id), url = COALESCE(?, url), error = ?, updated_at = datetime('now') WHERE id = ?")
      .run(status, extra.remoteId ?? null, extra.url ?? null, extra.error ?? null, targetId);
  };
  const platform = str(next.platform, 'platform');
  if (!isPlatform(platform)) return setStatus('failed', { error: `Unknown platform ${platform}` });
  db.prepare('UPDATE post_targets SET attempts = attempts + 1 WHERE id = ?').run(targetId);
  setStatus('uploading');
  try {
    const videoPath = str(next.video_path, 'video_path');
    // The file may have been re-rendered since the draft: platforms reject an upload whose announced size is wrong.
    const video = await probeVideo(videoPath).catch(() => {
      throw new Error(`Cannot read the video at ${videoPath}. It was moved or deleted.`);
    });
    // ffprobe read the draft but not this file: it is probably still being rendered.
    if (video.sizeBytes === 0 || (video.sizeBytes !== int(next.size_bytes, 0) && video.durationSec === null && typeof next.duration_sec === 'number')) {
      throw new Error(`The video at ${videoPath} is empty or incomplete. Wait for the render to finish, then Retry.`);
    }
    if (video.sizeBytes !== int(next.size_bytes, 0)) {
      console.log(`[post] target ${targetId}: the file changed since the draft (${int(next.size_bytes, 0)} -> ${video.sizeBytes} bytes); uploading the current one`);
      db.prepare('UPDATE posts SET size_bytes = ?, duration_sec = COALESCE(?, duration_sec), width = COALESCE(?, width), height = COALESCE(?, height) WHERE id = ?')
        .run(video.sizeBytes, video.durationSec, video.width, video.height, int(next.post_id));
    }
    const ctx: PublishContext = {
      accountId: str(next.account_id, 'account_id'),
      privacy: str(next.privacy, 'privacy'),
      videoPath,
      sizeBytes: video.sizeBytes,
      durationSec: video.durationSec ?? (typeof next.duration_sec === 'number' ? next.duration_sec : null),
      title: str(next.title, 'title'),
      description: str(next.description, 'description'),
      tags: JSON.parse(str(next.tags, 'tags')),
      publishAt,
      // Older TikTok drafts have no stored options: interactions off, no disclosure.
      tiktok: { ...NO_TIKTOK_OPTIONS, ...parseTikTokOptions(next.options) },
      onProcessing: (remoteId) => setStatus('processing', { remoteId }),
    };
    const done = await PUBLISHERS[platform](ctx);
    setStatus(publishAt ? 'scheduled' : 'published', done);
  } catch (err) {
    setStatus('failed', { error: err instanceof Error ? err.message : String(err) });
    console.error(`[post] target ${targetId} (${platform}) failed:`, err instanceof Error ? err.message : err);
  }
}

export function startPostWorker(): void {
  // A restart mid-upload leaves targets 'uploading'/'processing' forever. They may already be live,
  // so they become 'failed' (Retry-able) with a warning rather than 'waiting' (which would re-post).
  db.prepare(
    `UPDATE post_targets SET status = 'failed', updated_at = datetime('now'),
       error = 'Interrupted by a Channel Manager restart. Check the platform before using Retry: it may already be posted.'
     WHERE status IN ('uploading', 'processing')`,
  ).run();
  setInterval(() => {
    if (working) return;
    working = true;
    workOnce()
      .catch((err: unknown) => console.error('[post] worker crashed', err))
      .finally(() => { working = false; });
  }, 15_000);
}
