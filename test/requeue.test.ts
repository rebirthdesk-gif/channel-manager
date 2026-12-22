// Runs the real worker requeue step against an in-memory SQLite DB; never the live data\channels.db.
import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.DB_PATH = ':memory:';
process.env.GOOGLE_CLIENT_ID = 'test';
process.env.GOOGLE_CLIENT_SECRET = 'test';
const { db } = await import('../server/db.ts');
const { requeueFailed, retryPost } = await import('../server/posting.ts');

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

test('retryPost skips failed targets that already have a remote_id', () => {
  db.exec("INSERT INTO posts (id, video_path, title, description, tags) VALUES (2, 'y.mp4', 't2', '', '[]')");
  db.prepare("INSERT INTO post_targets (id, post_id, platform, account_id, privacy, status, error, attempts, remote_id, updated_at) VALUES (6, 2, 'instagram', 'a', 'public', 'failed', 'timeout', 1, 'ig_123', '2020-01-01 00:00:00')").run();
  db.prepare("INSERT INTO post_targets (id, post_id, platform, account_id, privacy, status, error, attempts, remote_id, updated_at) VALUES (7, 2, 'youtube', 'a', 'public', 'failed', 'timeout', 1, NULL, '2020-01-01 00:00:00')").run();
  assert.equal(retryPost(2), 1);
  assert.equal(row(6)?.status, 'failed');
  assert.deepEqual({ ...row(7) }, { status: 'waiting', error: null });
});

// Regression: an Instagram container id was taken for a live post, so uploads that failed in processing were never retried.
test('Instagram processing failures retry despite their container id; a failed publish does not', () => {
  db.exec("INSERT INTO posts (id, video_path, title, description, tags) VALUES (3, 'z.mp4', 't3', '', '[]')");
  const add = db.prepare("INSERT INTO post_targets (id, post_id, platform, account_id, privacy, status, error, attempts, remote_id, updated_at) VALUES (?, 3, 'instagram', 'a', 'public', 'failed', ?, 1, 'container', '2020-01-01 00:00:00')");
  add.run(8, IG_ERR);
  add.run(9, 'Instagram publish failed (400): x');
  assert.equal(requeueFailed(Date.now()), 1);
  assert.equal(row(8)?.status, 'waiting');
  assert.equal(row(9)?.status, 'failed');
  assert.equal(retryPost(3), 0);
});
