import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.DB_PATH = ':memory:';
process.env.GOOGLE_CLIENT_ID = 'test';
process.env.GOOGLE_CLIENT_SECRET = 'test';
const { checkPosts, dismissProblem, facebookRemote, judge, localProblem, openProblems, youtubeRemote } = await import('../server/livecheck.ts');
const { db } = await import('../server/db.ts');

const MIN = 60_000;
const at = Date.parse('2026-12-24T01:00:00Z');

test('only the platform decides that a post is live', () => {
  assert.deepEqual(judge('YouTube', at, { kind: 'live' }, at + MIN), { published: true, problem: null });
  assert.deepEqual(judge('YouTube', at, { kind: 'scheduled', at }, at + 5 * MIN), { published: false, problem: null });
  assert.match(judge('YouTube', at, { kind: 'scheduled', at }, at + 16 * MIN).problem ?? '', /^Late/);
});

// Regression: post 50's deleted videos were still shown as scheduled.
test('missing and moved videos raise a problem before their time', () => {
  assert.match(judge('Facebook', at, { kind: 'missing' }, at - 60 * MIN).problem ?? '', /^Not found on Facebook/);
  assert.match(judge('YouTube', at, { kind: 'scheduled', at: at + 60 * MIN }, at - 60 * MIN).problem ?? '', /different time/);
});

test('an unreachable platform is not an alarm until long after the time', () => {
  assert.equal(judge('YouTube', at, { kind: 'unknown', why: 'offline' }, at + 30 * MIN).problem, null);
  assert.match(judge('YouTube', at, { kind: 'unknown', why: 'offline' }, at + 121 * MIN).problem ?? '', /Could not confirm/);
});

test('reads YouTube and Facebook answers', () => {
  assert.equal(youtubeRemote(undefined).kind, 'missing');
  assert.equal(youtubeRemote({ status: { uploadStatus: 'processed', privacyStatus: 'public' } }).kind, 'live');
  assert.deepEqual(youtubeRemote({ status: { uploadStatus: 'processed', privacyStatus: 'private', publishAt: '2026-12-24T01:00:00Z' } }), { kind: 'scheduled', at });
  assert.equal(youtubeRemote({ status: { uploadStatus: 'processed', privacyStatus: 'private' } }).kind, 'broken');
  assert.equal(youtubeRemote({ status: { uploadStatus: 'rejected', privacyStatus: 'private' } }).kind, 'broken');
  assert.deepEqual(facebookRemote({ status: { publishing_phase: { publish_status: 'scheduled', publish_time: '2026-12-24T01:00:00+0000' } } }), { kind: 'scheduled', at });
  assert.equal(facebookRemote({ status: { publishing_phase: { publish_status: 'published' } } }).kind, 'live');
  assert.equal(facebookRemote({ error: { code: 100, error_subcode: 33 } }).kind, 'missing');
  assert.equal(facebookRemote({ error: { code: 190 } }).kind, 'unknown'); // expired login is not a missing video
});

test('failures alert once retries are used up; old ones stay quiet', () => {
  const f = { platform: 'instagram', status: 'failed', error: 'Instagram upload failed (400): x', attempts: 1, updated: at, at };
  assert.equal(localProblem(f, at + MIN), null); // will retry by itself
  assert.equal(localProblem({ ...f, attempts: 3 }, at + MIN), f.error);
  assert.equal(localProblem({ ...f, attempts: 3 }, at + 4 * 24 * 60 * MIN), null);
  assert.equal(localProblem({ ...f, status: 'waiting' }, at + 30 * MIN), null);
  assert.match(localProblem({ ...f, status: 'waiting' }, at + 46 * MIN) ?? '', /^Late/);
});

test('a solved problem is cleared, and the platform is not asked about local posts', async () => {
  db.exec("INSERT INTO posts (id, video_path, title, approved_at) VALUES (9, 'z.mp4', 't', datetime('now'))");
  db.exec("INSERT INTO post_targets (id, post_id, platform, account_id, privacy, status, problem, dismissed) VALUES (9, 9, 'instagram', 'a', 'public', 'published', 'Late: x', 'Late: x')");
  await checkPosts();
  assert.deepEqual({ ...db.prepare('SELECT status, problem, dismissed FROM post_targets WHERE id = 9').get() }, { status: 'published', problem: null, dismissed: null });
  db.exec('DELETE FROM posts');
});

test('dismissing hides a problem, and frees a deleted video to be posted again', () => {
  db.exec("INSERT INTO posts (id, video_path, title, approved_at) VALUES (1, 'a.mp4', 't', datetime('now'))");
  db.exec("INSERT INTO post_targets (id, post_id, platform, account_id, privacy, status, problem) VALUES (1, 1, 'youtube', 'a', 'public', 'scheduled', 'Not found on YouTube. x'), (2, 1, 'facebook', 'a', 'public', 'scheduled', 'Late: x')");
  assert.equal(openProblems().length, 2);
  assert.equal(dismissProblem(1), true);
  assert.equal(dismissProblem(2), true);
  assert.equal(openProblems().length, 0);
  assert.deepEqual(db.prepare('SELECT status FROM post_targets ORDER BY id').all().map((r) => r.status), ['replaced', 'scheduled']);
  db.exec("UPDATE post_targets SET problem = 'Not found on Facebook. y' WHERE id = 2");
  assert.equal(openProblems().length, 1); // a new problem shows again
});
