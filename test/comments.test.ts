import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.DB_PATH = ':memory:';
process.env.GOOGLE_CLIENT_ID = 'test';
process.env.GOOGLE_CLIENT_SECRET = 'test';
const { fillReplies, inbox, markCommentsSeen, parseFacebook, parseInstagram, parseYouTube, saveComments, unseenComments } = await import('../server/comments.ts');
const { db } = await import('../server/db.ts');
db.exec("INSERT INTO channels (id, title, uploads_playlist, refresh_token) VALUES ('me', 'Me', 'u', 't')");
db.exec("INSERT INTO videos (id, channel_id, title, published_at) VALUES ('v1', 'me', 'My video', '2026-12-01T00:00:00Z')");

const now = new Date().toISOString();
const yt = (id: string, author: string, text: string, publishedAt = now) => ({ id, snippet: { authorDisplayName: author, authorChannelId: { value: author }, textDisplay: text, publishedAt } });
const thread = (top: ReturnType<typeof yt>, replies: ReturnType<typeof yt>[] = []) => ({ snippet: { videoId: 'v1', totalReplyCount: replies.length, topLevelComment: top }, replies: { comments: replies } });

test('YouTube threads keep replies, know your own, and link to the comment', () => {
  const f = parseYouTube({ items: [thread(yt('c1', 'fan', 'Nice'), [yt('c1.r', 'me', 'Thanks')])] }, 'me');
  assert.deepEqual(f.comments.map((c) => [c.id, c.parentId, c.mine]), [['c1', null, false], ['c1.r', 'c1', true]]);
  assert.equal(f.comments[0]?.url, 'https://www.youtube.com/watch?v=v1&lc=c1');
  assert.equal(f.complete, 'all');
  assert.deepEqual(parseYouTube({ items: [], nextPageToken: 'x' }, 'me').complete, []); // partial answers never delete
});

test('Instagram works without usernames; Facebook reads nested replies', () => {
  const ig = parseInstagram({ data: [{ id: 'm', caption: 'Title\nmore', permalink: 'https://i/p', comments: { data: [{ id: 'a', text: 'hi', timestamp: '2026-12-20T10:00:00+0000' }] } }, { id: 'n' }] }, 'me');
  assert.deepEqual(ig.comments.map((c) => [c.postTitle, c.author, c.mine, c.createdAt]), [['Title', null, false, '2026-12-20T10:00:00.000Z']]);
  assert.deepEqual(ig.complete, ['m', 'n']);
  const fb = parseFacebook({ data: [{ id: 'p', comments: { paging: { next: 'x' }, data: [{ id: 'a', message: 'hi', created_time: '2026-12-20T10:00:00+0000', comments: { data: [{ id: 'b', message: 'yo', from: { id: 'page', name: 'Me' }, created_time: '2026-12-20T11:00:00+0000' }] } }] } }] }, 'page');
  assert.deepEqual(fb.comments.map((c) => [c.id, c.parentId, c.mine]), [['a', null, false], ['b', 'a', true]]);
  assert.deepEqual(fb.complete, []);
});

test('replies YouTube left out are fetched', async () => {
  const t = thread(yt('c1', 'fan', 'a'), [yt('r1', 'fan', 'b')]);
  const json = { items: [{ ...t, snippet: { ...t.snippet, totalReplyCount: 2 } }] };
  const f = parseYouTube(await fillReplies(json, async (id) => ({ items: id === 'c1' ? [yt('r2', 'fan', 'c'), yt('r1', 'fan', 'b')] : [] })), 'me');
  assert.deepEqual([f.comments.map((c) => c.id), f.complete], [['c1', 'r2', 'r1'], 'all']);
});

test('your own Instagram reply is recognised, also when it was stored as unread before', () => {
  const load = (user?: object) => parseInstagram({ data: [{ id: 'm', comments: { data: [{ id: 'own', text: 'hi', timestamp: now, user }] } }] }, 'me');
  db.exec("INSERT INTO ig_accounts (id, username, access_token) VALUES ('ig', 'me', 't')");
  saveComments('instagram', 'ig', load());
  assert.equal(unseenComments(), 1);
  assert.deepEqual(saveComments('instagram', 'ig', load({ id: 'ig' })), []);
  assert.equal(unseenComments(), 0);
  db.exec('DELETE FROM comments');
});

test('first import is silent, later comments notify once, your own never do', () => {
  const load = (...items: ReturnType<typeof thread>[]) => saveComments('youtube', 'me', parseYouTube({ items }, 'me')).map((c) => c.id);
  assert.deepEqual(load(thread(yt('c1', 'fan', 'old'))), []);
  assert.deepEqual(load(thread(yt('c1', 'fan', 'old')), thread(yt('c2', 'fan2', 'new')), thread(yt('c3', 'me', 'mine')), thread(yt('c4', 'fan', 'from an older video', '2026-01-01T00:00:00Z'))), ['c2']);
  assert.deepEqual(load(thread(yt('c1', 'fan', 'edited')), thread(yt('c2', 'fan2', 'new'))), []); // c3 was deleted on YouTube
  assert.deepEqual(inbox().comments.map((c) => [c.id, c.text, c.post_title]).sort(), [['c1', 'edited', 'My video'], ['c2', 'new', 'My video']]);
  assert.equal(unseenComments(), 2);
  markCommentsSeen(['youtube:c1']); // c2 was not on screen
  assert.equal(unseenComments(), 1);
  markCommentsSeen(['youtube:c2']);
  assert.equal(unseenComments(), 0);
});

// The very first comment on a quiet account must still notify.
test('an account with no comments yet counts as imported', () => {
  db.exec("INSERT INTO fb_pages (id, name, access_token) VALUES ('page', 'P', 't')");
  assert.deepEqual(saveComments('facebook', 'page', { comments: [], complete: [] }), []);
  const c = { id: 'x', parentId: null, post: 'p', postTitle: null, author: null, text: 'first', createdAt: now, url: null, mine: false };
  assert.deepEqual(saveComments('facebook', 'page', { comments: [c], complete: ['p'] }).map((x) => x.id), ['x']);
});
