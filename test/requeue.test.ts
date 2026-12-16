// Runs the real worker requeue step against an in-memory SQLite DB; never the live data\channels.db.
import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.DB_PATH = ':memory:';
process.env.GOOGLE_CLIENT_ID = 'test';
process.env.GOOGLE_CLIENT_SECRET = 'test';
const { db } = await import('../server/db.ts');
const { requeueFailed } = await import('../server/posting.ts');

const IG_ERR = 'Instagram upload failed (400): ProcessingFailedError';
db.exec("INSERT INTO posts (id, video_path, title, description, tags) VALUES (1, 'x.mp4', 't', '', '[]')");
const add = (id: number, platform: string, error: string, attempts: number, updatedAt: string): void => {
  db.prepare("INSERT INTO post_targets (id, post_id, platform, account_id, privacy, status, error, attempts, updated_at) VALUES (?, 1, ?, 'a', 'public', 'failed', ?, ?, ?)")
    .run(id, platform, error, attempts, updatedAt);
};
const row = (id: number) => db.prepare('SELECT status, error FROM post_targets WHERE id = ?').get(id);

test('requeueFailed re-queues due Instagram failures and clears the error', () => {
  const now = Date.now();
  add(1, 'instagram', IG_ERR, 1, '2020-01-01 00:00:00'); // long ago: due
  add(2, 'instagram', IG_ERR, 1, new Date(now).toISOString().slice(0, 19).replace('T', ' ')); // just failed: backing off
  add(3, 'instagram', IG_ERR, 3, '2020-01-01 00:00:00'); // out of attempts
  add(4, 'instagram', IG_ERR, 1, 'garbage'); // unreadable date: not due
  add(5, 'tiktok', 'TikTok failed', 1, '2020-01-01 00:00:00');
  assert.equal(requeueFailed(now), 1);
  assert.deepEqual({ ...row(1) }, { status: 'waiting', error: null });
  for (const id of [2, 3, 4, 5]) assert.equal(row(id)?.status, 'failed');
});
