// Asks YouTube and Facebook whether scheduled videos are really there and really went live, and raises an alert when a
// post is missing, late or failed. A post becomes 'published' only when the platform says so, never by the clock.
import { db } from './db.ts';
import { accessTokenFor } from './google.ts';
import { int, isRecord, optStr, rec, records, str } from './json.ts';
import { notify } from './notify.ts';
import { autoRetryDue, parseSqliteUtc } from './schedule.ts';

const MIN = 60_000;
const LATE_AFTER_MS = 15 * MIN; // platforms publish within seconds to a few minutes
const IG_LATE_AFTER_MS = 45 * MIN; // this PC uploads one at a time, with retries
const FAILED_DAYS = 3; // older failures are history, not news
const FULL_CHECK_MS = 60 * MIN;

export type Remote =
  | { kind: 'live' }
  | { kind: 'scheduled'; at: number }
  | { kind: 'missing' }
  | { kind: 'broken'; why: string }
  | { kind: 'unknown'; why: string }; // could not ask: says nothing about the post

export type Verdict = { published: boolean; problem: string | null };

/** What a natively scheduled post's real state means. Pure. */
export function judge(platform: string, scheduledAt: number, remote: Remote, now: number): Verdict {
  const late = now - scheduledAt;
  const ok: Verdict = { published: false, problem: null };
  const bad = (problem: string): Verdict => ({ published: false, problem });
  switch (remote.kind) {
    case 'live': return { published: true, problem: null };
    case 'missing': return bad(`Not found on ${platform}. It was deleted, or this app lost access to it.`);
    case 'broken': return bad(`${platform}: ${remote.why}`);
    case 'scheduled':
      if (late > LATE_AFTER_MS) return bad(`Late: ${platform} has not published it yet.`);
      return Math.abs(remote.at - scheduledAt) > MIN ? bad(`${platform} will publish it at a different time: ${new Date(remote.at).toLocaleString()}.`) : ok;
    case 'unknown': return late > 2 * 60 * MIN ? bad(`Could not confirm it went live (${remote.why}).`) : ok;
  }
}

/** One item of videos.list (part=status), or undefined when YouTube did not return the video. */
export function youtubeRemote(item: Record<string, unknown> | undefined): Remote {
  if (!item) return { kind: 'missing' };
  const s = rec(item.status);
  const upload = optStr(s.uploadStatus);
  if (upload === 'rejected' || upload === 'failed') return { kind: 'broken', why: `upload ${upload} (${optStr(s.rejectionReason) ?? optStr(s.failureReason) ?? 'no reason given'})` };
  if (s.privacyStatus === 'public') return { kind: 'live' };
  const at = Date.parse(optStr(s.publishAt) ?? '');
  return Number.isNaN(at) ? { kind: 'broken', why: 'the video is not public and has no publish time' } : { kind: 'scheduled', at };
}

/** Answer of GET /{video-id}?fields=status. */
export function facebookRemote(json: unknown): Remote {
  const body = rec(json);
  if (isRecord(body.error)) {
    const { code, error_subcode: sub } = body.error;
    return code === 100 && sub === 33 ? { kind: 'missing' } : { kind: 'unknown', why: `Facebook error ${String(code)}` };
  }
  const phase = rec(rec(body.status).publishing_phase);
  if (phase.publish_status === 'published') return { kind: 'live' };
  if (phase.publish_status === 'error' || rec(body.status).video_status === 'error') return { kind: 'broken', why: 'publishing failed' };
  const at = typeof phase.publish_time === 'number' ? phase.publish_time * 1000 : Date.parse(optStr(phase.publish_time) ?? '');
  if (phase.publish_status === 'scheduled' && !Number.isNaN(at)) return { kind: 'scheduled', at };
  return { kind: 'unknown', why: 'no publish status yet' };
}

type Row = { id: number; platform: string; account: string; status: string; remoteId: string | null; at: number | null; error: string | null; attempts: number; updated: number; problem: string | null; title: string };

function rows(): Row[] {
  return db.prepare(
    `SELECT t.id, t.platform, t.account_id, t.status, t.remote_id, t.error, t.attempts, t.updated_at, t.problem, p.scheduled_at, p.approved_at, p.title
     FROM post_targets t JOIN posts p ON p.id = t.post_id
     WHERE p.approved_at IS NOT NULL AND (t.status IN ('scheduled', 'waiting', 'failed') OR t.problem IS NOT NULL)`,
  ).all().map((r) => {
    const at = Date.parse(optStr(r.scheduled_at) ?? '');
    return {
      id: int(r.id), platform: str(r.platform, 'platform'), account: str(r.account_id, 'account_id'), status: str(r.status, 'status'), remoteId: optStr(r.remote_id),
      at: Number.isNaN(at) ? parseSqliteUtc(str(r.approved_at, 'approved_at')) : at, error: optStr(r.error), attempts: int(r.attempts, 0),
      updated: parseSqliteUtc(str(r.updated_at, 'updated_at')) ?? 0, problem: optStr(r.problem), title: str(r.title, 'title'),
    };
  });
}

/** Problems visible without asking a platform: failed uploads and posts this PC should have sent by now. */
export function localProblem(r: Pick<Row, 'platform' | 'status' | 'error' | 'attempts' | 'updated' | 'at'>, now: number): string | null {
  if (r.status === 'failed') {
    const retrying = autoRetryDue(r.platform, r.error, r.attempts, 0, Number.MAX_SAFE_INTEGER);
    return retrying || now - r.updated > FAILED_DAYS * 24 * 60 * MIN ? null : (r.error ?? 'Upload failed.');
  }
  return r.status === 'waiting' && r.at !== null && now - r.at > IG_LATE_AFTER_MS ? 'Late: it has not been uploaded yet.' : null;
}

async function youtubeStates(token: string, ids: readonly string[]): Promise<Map<string, Remote>> {
  const out = new Map<string, Remote>();
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50);
    const res = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=status&id=${batch.join(',')}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`YouTube error ${res.status}`);
    const items = records(rec(await res.json()).items);
    for (const id of batch) out.set(id, youtubeRemote(items.find((v) => v.id === id)));
  }
  return out;
}

async function askPlatforms(targets: readonly Row[]): Promise<Map<number, Remote>> {
  const out = new Map<number, Remote>();
  const unknown = (err: unknown): Remote => ({ kind: 'unknown', why: err instanceof Error ? err.message : String(err) });
  const yt = targets.filter((t) => t.platform === 'youtube');
  for (const account of new Set(yt.map((t) => t.account))) {
    const mine = yt.filter((t) => t.account === account);
    try {
      const token = await accessTokenFor(str(db.prepare('SELECT refresh_token AS t FROM channels WHERE id = ?').get(account)?.t, 'refresh token'));
      const ids = mine.flatMap((t) => (t.remoteId ? [t.remoteId] : []));
      const states = await youtubeStates(token, ids);
      // Ask again before calling a video missing: one incomplete answer must not raise an alarm.
      const gone = ids.filter((id) => states.get(id)?.kind === 'missing');
      if (gone.length) for (const [id, s] of await youtubeStates(token, gone)) states.set(id, s);
      for (const t of mine) out.set(t.id, states.get(t.remoteId ?? '') ?? { kind: 'missing' });
    } catch (err) {
      for (const t of mine) out.set(t.id, unknown(err));
    }
  }
  for (const t of targets.filter((x) => x.platform === 'facebook')) {
    try {
      const token = str(db.prepare('SELECT access_token AS t FROM fb_pages WHERE id = ?').get(t.account)?.t, 'page token');
      const res = await fetch(`https://graph.facebook.com/v27.0/${t.remoteId}?fields=status`, { headers: { Authorization: `Bearer ${token}` } });
      const json: unknown = await res.json();
      out.set(t.id, facebookRemote(json));
    } catch (err) {
      out.set(t.id, unknown(err));
    }
  }
  return out;
}

let lastFull = 0;
let checking = false;

/** Runs every few minutes: due posts each time, everything still ahead once an hour. */
export async function checkPosts(now = Date.now()): Promise<void> {
  if (checking) return;
  checking = true;
  try {
    const full = now - lastFull >= FULL_CHECK_MS;
    if (full) lastFull = now;
    const all = rows();
    const native = all.filter((t) => t.status === 'scheduled' && t.remoteId !== null && t.at !== null && (full || t.at <= now || t.problem !== null));
    const states = await askPlatforms(native);
    const fresh: Row[] = [];
    // The status guard keeps a slow check from overwriting what the upload worker did meanwhile.
    const save = db.prepare("UPDATE post_targets SET problem = ?1, dismissed = CASE WHEN ?1 IS NULL THEN NULL ELSE dismissed END, status = ?2, checked_at = datetime('now') WHERE id = ?3 AND status = ?4");
    for (const t of all) {
      const remote = states.get(t.id);
      if (t.status === 'scheduled' && !remote) continue; // not due for a check: keep what we know
      const v: Verdict = remote ? judge(t.platform === 'youtube' ? 'YouTube' : 'Facebook', t.at ?? now, remote, now) : { published: false, problem: localProblem(t, now) };
      const changed = save.run(v.problem, v.published ? 'published' : t.status, t.id, t.status).changes > 0;
      if (changed && v.problem !== null && t.problem === null) fresh.push({ ...t, problem: v.problem });
    }
    const first = fresh[0];
    if (first) {
      for (const f of fresh) console.log(`[check] target ${f.id} (${f.platform}): ${f.problem}`);
      await notify(fresh.length === 1 ? `Post needs attention: ${first.platform}` : `${fresh.length} posts need attention`, `${first.title} - ${first.problem}`);
    }
  } finally {
    checking = false;
  }
}

export type Problem = { target_id: number; post_id: number; platform: string; title: string; problem: string };

export function openProblems(): Problem[] {
  return db.prepare(
    `SELECT t.id AS target_id, t.post_id, t.platform, p.title, t.problem FROM post_targets t JOIN posts p ON p.id = t.post_id
     WHERE t.problem IS NOT NULL AND t.dismissed IS NOT t.problem ORDER BY p.scheduled_at`,
  ).all().map((r) => ({ target_id: int(r.target_id), post_id: int(r.post_id), platform: str(r.platform, 'platform'), title: str(r.title, 'title'), problem: str(r.problem, 'problem') }));
}

/** Hides a problem the user knows about. A video they removed themselves stops being checked, so it can be posted again. */
export function dismissProblem(targetId: number): boolean {
  db.prepare("UPDATE post_targets SET status = 'replaced' WHERE id = ? AND status = 'scheduled' AND problem LIKE 'Not found on %'").run(targetId);
  return db.prepare('UPDATE post_targets SET dismissed = problem WHERE id = ? AND problem IS NOT NULL').run(targetId).changes > 0;
}
