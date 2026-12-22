// Checks before a post goes out: missing or changed file, the same video twice, and posts too close together.
import { stat } from 'node:fs/promises';
import { db } from './db.ts';
import { int, optStr, str } from './json.ts';

export type Warning = { level: 'block' | 'warn'; message: string };
export type Slot = { postId: number; platform: string; accountId: string; path: string; title: string; at: string | null; status: string };

const ACTIVE = new Set(['waiting', 'uploading', 'processing', 'scheduled', 'published']);
const CLASH_MS = 60 * 60_000;
const normal = (path: string): string => path.replaceAll('\\', '/').toLowerCase();

/** Compares one post's targets with every other post's. Pure. */
export function compareSlots(mine: readonly Slot[], others: readonly Slot[]): Warning[] {
  const out = new Map<string, Warning>();
  const add = (w: Warning): void => { out.set(w.message, w); };
  for (const m of mine) {
    for (const o of others) {
      if (o.postId === m.postId || o.platform !== m.platform || o.accountId !== m.accountId || !ACTIVE.has(o.status)) continue;
      if (normal(o.path) === normal(m.path)) add({ level: 'block', message: `This video is already ${o.status} on ${m.platform} (post ${o.postId}).` });
      else if (o.title === m.title) add({ level: 'warn', message: `Post ${o.postId} on ${m.platform} has the same title.` });
      if (m.at && o.at && Math.abs(Date.parse(m.at) - Date.parse(o.at)) < CLASH_MS) {
        add({ level: 'warn', message: `Less than an hour from post ${o.postId} on ${m.platform}.` });
      }
    }
  }
  return [...out.values()];
}

/** Everything worth knowing before post `id` goes out. Only targets that have not been uploaded yet are checked. */
export async function checkPost(id: number): Promise<Warning[]> {
  const post = db.prepare('SELECT video_path, size_bytes FROM posts WHERE id = ?').get(id);
  if (!post) return [];
  const all = db.prepare(
    `SELECT p.id, t.platform, t.account_id, p.video_path, p.title, p.scheduled_at, t.status
     FROM posts p JOIN post_targets t ON t.post_id = p.id`,
  ).all().map((r): Slot => ({
    postId: int(r.id), platform: str(r.platform, 'platform'), accountId: str(r.account_id, 'account_id'), path: str(r.video_path, 'video_path'),
    title: str(r.title, 'title'), at: optStr(r.scheduled_at), status: str(r.status, 'status'),
  }));
  const mine = all.filter((s) => s.postId === id && (s.status === 'draft' || s.status === 'waiting'));
  if (mine.length === 0) return [];
  const out = compareSlots(mine, all);
  const size = await stat(str(post.video_path, 'video_path')).then((s) => s.size, () => null);
  if (size === null) out.unshift({ level: 'block', message: 'The video file is missing or was moved.' });
  else if (size !== int(post.size_bytes, 0)) out.push({ level: 'warn', message: 'The video file changed after this post was created. The current file will be uploaded.' });
  return out;
}
