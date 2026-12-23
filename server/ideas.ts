// Idea backlog: video ideas ranked by how each show and hook type did before, with a push towards variety.
import { db } from './db.ts';
import { insights, type Insights, type ShortRow } from './insights.ts';
import { int, optStr, rec, str } from './json.ts';
import { DAY_MS, hookGroup, parseTitle, showName, type GroupInsight } from './performance.ts';
import { askOmniRoute } from './report.ts';

type Lift = { platform: 'YouTube' | 'Instagram'; lift: number; n: number };
export type Rank = { score: number; reasons: string[] };
export type Suggestion = { world: string; hook: string };
export type IdeaResult = { platform: 'youtube' | 'instagram'; ratio: number | null };
export type Idea = {
  id: number; world: string | null; hook: string; note: string; source: 'me' | 'omniroute';
  post: { id: number; title: string; scheduled_at: string | null } | null; results: IdeaResult[]; rank: Rank;
};

const RECENT_MS = 7 * DAY_MS;
const REPEAT = 0.85; // each queued or recent video of the same show counts against another one
const key = (s: string): string => s.trim().toLowerCase();
const times = (n: number): string => `${n.toFixed(2)}×`;

/** Shows and hook types multiply; an unknown one counts as typical. Pure. */
export function rankIdea(world: string | null, shows: readonly Lift[], hooks: readonly Lift[], repeats: number): Rank {
  // Geometric mean, so 2× on one platform and 0.5× on the other is typical.
  const mean = (ls: readonly Lift[]): number => (ls.length ? Math.exp(ls.reduce((sum, l) => sum + Math.log(l.lift), 0) / ls.length) : 1);
  const say = (ls: readonly Lift[]): string => ls.map((l) => `${times(l.lift)} on ${l.platform} (${l.n} ${l.n === 1 ? 'video' : 'videos'})`).join(', ');
  const reasons: string[] = [];
  if (!world) reasons.push('No show set');
  else reasons.push(shows.length ? `${world}: ${say(shows)}` : `${world}: no results yet`);
  if (hooks.length) reasons.push(`This type of hook: ${say(hooks)}`);
  if (repeats) reasons.push(`${repeats} ${repeats === 1 ? 'video' : 'videos'} of this show queued or posted in the last 7 days`);
  return { score: mean(shows) * mean(hooks) * REPEAT ** Math.min(repeats, 4), reasons };
}

function lifts(all: Insights, pick: (p: Insights['youtube']) => GroupInsight[], group: string | null): Lift[] {
  if (!group) return [];
  return ([['YouTube', all.youtube], ['Instagram', all.instagram]] as const).flatMap(([platform, p]) => {
    const g = pick(p).find((x) => key(x.group) === key(group));
    return g ? [{ platform, lift: g.lift, n: g.n }] : [];
  });
}

/** Queued and recent videos per show. A title that was posted twice counts once. */
function repeatsByShow(now: number): Map<string, number> {
  const out = new Map<string, number>();
  const rows = db.prepare('SELECT DISTINCT title FROM posts WHERE approved_at IS NOT NULL AND datetime(COALESCE(scheduled_at, approved_at)) >= datetime(?)').all(new Date(now - RECENT_MS).toISOString());
  for (const r of rows) {
    const { world } = parseTitle(str(r.title, 'title'));
    if (world) out.set(key(world), (out.get(key(world)) ?? 0) + 1);
  }
  return out;
}

function results(postId: number, shorts: ReadonlyMap<string, ShortRow>): IdeaResult[] {
  return db.prepare("SELECT platform, remote_id FROM post_targets WHERE post_id = ? AND platform IN ('youtube', 'instagram') AND status = 'published' ORDER BY id DESC").all(postId)
    .map((t): IdeaResult => {
      const platform = t.platform === 'youtube' ? 'youtube' : 'instagram';
      const score = shorts.get(`${platform}:${optStr(t.remote_id) ?? ''}`)?.score;
      return { platform, ratio: score?.kind === 'scored' ? score.ratio : null };
    });
}

/** Unused ideas best first, then used ones newest first; plus the posts an idea can be linked to and the shows known so far. */
export function listIdeas(now = Date.now()): { ideas: Idea[]; posts: { id: number; title: string }[]; shows: string[] } {
  const all = insights(now);
  const repeats = repeatsByShow(now);
  const shorts = new Map([...all.youtube.shorts.map((s) => [`youtube:${s.id}`, s] as const), ...all.instagram.shorts.map((s) => [`instagram:${s.id}`, s] as const)]);
  const ideas = db.prepare(
    `SELECT i.id, i.world, i.hook, i.note, i.source, p.id AS post_id, p.title, p.scheduled_at FROM ideas i LEFT JOIN posts p ON p.id = i.post_id ORDER BY i.id DESC`,
  ).all().map((r): Idea => {
    const world = optStr(r.world);
    const hook = str(r.hook, 'hook');
    const postId = r.post_id === null ? null : int(r.post_id);
    return {
      id: int(r.id), world, hook, note: str(r.note, 'note'), source: r.source === 'omniroute' ? 'omniroute' : 'me',
      post: postId === null ? null : { id: postId, title: str(r.title, 'title'), scheduled_at: optStr(r.scheduled_at) },
      results: postId === null ? [] : results(postId, shorts),
      rank: rankIdea(world, lifts(all, (p) => p.groups.world, world), lifts(all, (p) => p.groups.hook, hookGroup(hook)), world ? repeats.get(key(world)) ?? 0 : 0),
    };
  });
  const posts = db.prepare('SELECT id, title FROM posts ORDER BY id DESC LIMIT 60').all().map((p) => ({ id: int(p.id), title: str(p.title, 'title') }));
  const shows = new Map([...all.youtube.shorts, ...all.instagram.shorts, ...posts.map((p) => parseTitle(p.title))].flatMap((x) => (x.world ? [[key(x.world), x.world] as const] : [])));
  return {
    ideas: [...ideas.filter((i) => !i.post).sort((a, b) => b.rank.score - a.rank.score), ...ideas.filter((i) => i.post)],
    posts, shows: [...shows.values()].sort(),
  };
}

export function addIdea(input: unknown): number {
  const b = rec(input);
  const text = (u: unknown, max: number): string => (typeof u === 'string' ? u.trim().slice(0, max) : '');
  const hook = text(b.hook, 120);
  if (!hook) throw new Error('Write the idea first.');
  const world = showName(text(b.world, 60)) || null;
  if (findSame(world, hook)) throw new Error('This idea is already in the backlog.');
  return Number(db.prepare('INSERT INTO ideas (world, hook, note, source) VALUES (?, ?, ?, ?)')
    .run(world, hook, text(b.note, 300), b.source === 'omniroute' ? 'omniroute' : 'me').lastInsertRowid);
}

const findSame = (world: string | null, hook: string): boolean =>
  db.prepare("SELECT 1 FROM ideas WHERE lower(hook) = lower(?) AND lower(COALESCE(world, '')) = lower(?)").get(hook, world ?? '') !== undefined;

/** Links an idea to the post made from it, or puts it back in the backlog with null. */
export function linkIdea(id: number, postId: number | null): boolean {
  if (postId !== null && !db.prepare('SELECT 1 FROM posts WHERE id = ?').get(postId)) return false;
  return db.prepare('UPDATE ideas SET post_id = ? WHERE id = ?').run(postId, id).changes > 0;
}

export const deleteIdea = (id: number): boolean => db.prepare('DELETE FROM ideas WHERE id = ?').run(id).changes > 0;

/** Reads "Show | Hook" lines and drops everything else, because OmniRoute sometimes answers something unrelated. */
export function parseSuggestions(answer: string, taken: ReadonlySet<string>): Suggestion[] {
  const out = new Map<string, Suggestion>();
  for (const line of answer.split(/\r?\n/)) {
    const m = /^\s*(?:[-*•]|\d+[.)])?\s*([^|]{2,60}?)\s*\|\s*([^|]{4,90}?)[\s.]*$/.exec(line.replaceAll('**', ''));
    const [, world, hook] = m ?? [];
    if (!world || !hook || /^show$/i.test(world) || /^[-:\s]+$/.test(hook) || taken.has(key(hook))) continue;
    out.set(key(hook), { world, hook });
  }
  return [...out.values()].slice(0, 6);
}

let asking: Promise<Suggestion[]> | null = null;

/** Asks OmniRoute for ideas. Nothing is saved until you keep one. Concurrent callers share a run. */
export function suggestIdeas(): Promise<Suggestion[]> {
  asking ??= ask().finally(() => { asking = null; });
  return asking;
}

async function ask(): Promise<Suggestion[]> {
  const { ideas, posts, shows } = listIdeas();
  const old = [...ideas.map((i) => i.hook), ...posts.flatMap((p) => parseTitle(p.title).hook ?? [])];
  // Quotes and special dashes do not survive the PowerShell command line.
  const prompt = [
    'Suggest 6 new ideas for short anime what-if videos: the viewer is reborn as a baby in an anime world and lives one whole life with a power that has a clear cost or limit.',
    'Answer with exactly 6 lines and nothing else, each in the form: Show | Hook',
    'The hook is the end of the title, at most 45 characters, concrete and surprising, such as a number, a debt, a promise or a rule. Use 6 different shows.',
    `At least 5 of the 6 shows must come from this list: ${shows.join(', ')}. At most one may be another popular anime.`,
    `Do not repeat these hooks: ${old.slice(0, 40).join('; ')}.`,
    'End of instructions. Write the 6 lines now.',
  ].join(' ').replaceAll('"', "'").replaceAll('–', '-').replaceAll('…', '...');
  for (let attempt = 1; attempt <= 2; attempt++) {
    const answer = await askOmniRoute(prompt);
    const found = answer ? parseSuggestions(answer, new Set(old.map(key))) : [];
    if (found.length) return found;
    if (answer) console.log(`[ideas] OmniRoute answer ${attempt} had no usable ideas`);
  }
  throw new Error('OmniRoute gave no usable ideas. Check that it is running, then try again.');
}
