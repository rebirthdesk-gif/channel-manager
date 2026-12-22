import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.DB_PATH = ':memory:';
process.env.GOOGLE_CLIENT_ID = 'test';
process.env.GOOGLE_CLIENT_SECRET = 'test';
const { compareSlots, checkPost } = await import('../server/preflight.ts');
const { approvePost } = await import('../server/posting.ts');
const { numbersMatch, weekOf } = await import('../server/report.ts');
const { db } = await import('../server/db.ts');

const slot = { postId: 1, platform: 'youtube', accountId: 'a', path: 'C:/v/one.mp4', title: 'One', at: '2027-01-01T01:00:00.000Z', status: 'draft' };

// Regression: posts 50 and 51 scheduled the same video on the same channel at the same time.
test('the same file on the same account is blocked, whatever the slashes or case', () => {
  const w = compareSlots([slot], [{ ...slot, postId: 2, path: 'c:\\v\\ONE.mp4', status: 'scheduled' }]);
  assert.deepEqual(w.map((x) => x.level), ['block', 'warn']);
});

test('other accounts, failed and replaced posts do not count', () => {
  const others = [{ ...slot, postId: 2, accountId: 'b', status: 'scheduled' }, { ...slot, postId: 3, status: 'failed' }, { ...slot, postId: 4, status: 'replaced' }];
  assert.deepEqual(compareSlots([slot], others), []);
});

test('posts under an hour apart get a warning, further apart none', () => {
  const other = { ...slot, postId: 2, path: 'x.mp4', title: 'Two', status: 'waiting' };
  assert.equal(compareSlots([slot], [{ ...other, at: '2027-01-01T01:59:00.000Z' }]).length, 1);
  assert.equal(compareSlots([slot], [{ ...other, at: '2027-01-01T02:00:00.000Z' }]).length, 0);
});

test('approval refuses a missing file unless forced', async () => {
  db.exec("INSERT INTO posts (id, video_path, title) VALUES (1, 'nowhere.mp4', 't')");
  db.exec("INSERT INTO post_targets (post_id, platform, account_id, privacy) VALUES (1, 'youtube', 'a', 'public')");
  assert.equal((await checkPost(1))[0]?.level, 'block');
  assert.equal((await approvePost(1)).ok, false);
  assert.equal(db.prepare('SELECT approved_at FROM posts WHERE id = 1').get()?.approved_at, null);
  assert.equal((await approvePost(1, true)).ok, true);
});

test('report text may only use numbers from the facts', () => {
  const facts = ['YouTube views: 1,234 in the 7 days to 2026-12-19, up 5%.'];
  assert.equal(numbersMatch('Views reached 1234, up 5%.', facts), true);
  assert.equal(numbersMatch('Views reached 1,300.', facts), false);
  assert.equal(weekOf('2026-12-23'), '2026-12-21');
  assert.equal(weekOf('2026-12-27'), '2026-12-21');
});
