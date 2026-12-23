import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.DB_PATH = ':memory:';
process.env.GOOGLE_CLIENT_ID = 'test';
process.env.GOOGLE_CLIENT_SECRET = 'test';
const { addIdea, deleteIdea, linkIdea, listIdeas, parseSuggestions, rankIdea } = await import('../server/ideas.ts');
const { db } = await import('../server/db.ts');

test('good shows rise, repeated shows sink, unknown shows count as typical', () => {
  const lift = (x: number) => [{ platform: 'YouTube' as const, lift: x, n: 3 }];
  assert.ok(rankIdea('A', lift(1.2), [], 0).score > rankIdea('B', [], [], 0).score);
  assert.equal(rankIdea('B', [], [], 0).score, 1);
  assert.ok(rankIdea('A', lift(1.2), [], 2).score < 1);
  assert.equal(rankIdea('A', [...lift(2), { platform: 'Instagram', lift: 0.5, n: 1 }], [], 0).score, 1);
  assert.match(rankIdea('A', lift(1.2), [], 1).reasons.join(' '), /A: 1\.20× on YouTube \(3 videos\) 1 video of this show/);
});

test('queued videos of a show push its ideas down, also with the new title style', () => {
  const soon = new Date(Date.now() + 86_400_000).toISOString();
  db.prepare("INSERT INTO posts (id, video_path, title, scheduled_at, approved_at) VALUES (1, 'a.mp4', 'Reborn in Naruto… A 90-Year Lie', ?, datetime('now'))").run(soon);
  addIdea({ world: 'naruto', hook: 'One Promise' });
  addIdea({ world: 'Bleach', hook: 'Borrowed Sword', source: 'omniroute' });
  assert.deepEqual(listIdeas().ideas.map((i) => [i.world, i.source]), [['Bleach', 'omniroute'], ['naruto', 'me']]);
  assert.throws(() => addIdea({ world: 'Naruto', hook: 'one promise' }), /already/);
  assert.throws(() => addIdea({ hook: '  ' }), /Write the idea/);
});

test('a post sent right away on the first day of the window still counts, and both names of a show match', () => {
  const now = Date.parse('2026-12-23T01:00:00Z');
  db.exec("INSERT INTO posts (id, video_path, title, approved_at) VALUES (5, 'b.mp4', 'Reborn in Demonic Emperor… X', '2026-12-16 23:00:00')");
  const id = addIdea({ world: 'magic emperor', hook: 'One Line' });
  const idea = listIdeas(now).ideas.find((i) => i.id === id);
  assert.equal(idea?.world, 'Demonic Emperor');
  assert.match(idea?.rank.reasons.join(' ') ?? '', /1 video of this show/);
  deleteIdea(id);
});

test('an idea follows its post and returns when the post is deleted', () => {
  const id = listIdeas().ideas.find((i) => i.world === 'naruto')?.id ?? 0;
  assert.equal(linkIdea(id, 99), false);
  assert.equal(linkIdea(id, 1), true);
  db.exec("INSERT INTO post_targets (post_id, platform, account_id, privacy, status, remote_id) VALUES (1, 'youtube', 'a', 'public', 'published', 'v1')");
  assert.deepEqual(listIdeas().ideas.find((i) => i.id === id)?.results, [{ platform: 'youtube', ratio: null }]);
  db.exec('DELETE FROM posts WHERE id = 1');
  assert.equal(listIdeas().ideas.find((i) => i.id === id)?.post, null);
  assert.equal(deleteIdea(id), true);
});

test('only "Show | Hook" lines become suggestions', () => {
  const answer = 'Sure! Here are ideas:\n1. **Naruto** | Every Lie Costs a Year\n- Bleach | Old Hook\nShow | Hook\n--- | ---\nBleach | Every lie costs a year.\nI can also help with code.';
  assert.deepEqual(parseSuggestions(answer, new Set(['old hook'])).map((s) => s.hook), ['Every lie costs a year']);
  assert.deepEqual(parseSuggestions('I skipped the review.', new Set()), []);
});
