// Weekly report. Every number is computed here; OmniRoute (optional, local) only turns them into prose, and its text is
// thrown away if it contains a number we did not give it.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { db, localDay } from './db.ts';
import { insights, type PlatformInsights } from './insights.ts';
import { int, isArray, str } from './json.ts';
import { DAY_MS, ptDay, shiftDay, type GroupInsight } from './performance.ts';

export type Report = { week: string; created_at: string; facts: string[]; text: string | null; source: 'omniroute' | 'numbers' };

const FINAL_AFTER_DAYS = 3;
const fmt = (n: number): string => Math.round(n).toLocaleString('en-US');
const times = (n: number): string => `${n.toFixed(n < 1 ? 2 : 1)}x`;

/** Monday (local) of the current week: one report per week. */
export function weekOf(today = localDay()): string {
  return shiftDay(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7));
}

function weekLine(name: string, sql: string, args: string[]): string {
  const end = ptDay(-FINAL_AFTER_DAYS);
  const window = (to: string): { n: number; total: number } => {
    const r = db.prepare(sql).get(...args, shiftDay(to, -6), to);
    return { n: int(r?.n, 0), total: int(r?.total, 0) };
  };
  const cur = window(end);
  const prev = window(shiftDay(end, -7));
  if (cur.n < 7) return `${name}: only ${cur.n} of 7 days have final data, so there is no weekly total yet.`;
  const change = prev.n < 7 ? 'no complete week before it to compare with'
    // A percentage of zero or of a loss means nothing.
    : prev.total <= 0 ? `against ${fmt(prev.total)} the week before`
    : `${cur.total >= prev.total ? 'up' : 'down'} ${Math.abs(Math.round((cur.total / prev.total - 1) * 100))}% from ${fmt(prev.total)} the week before`;
  return `${name}: ${fmt(cur.total)} in the 7 days to ${end}, ${change}.`;
}

function shortsLines(name: string, p: PlatformInsights): string[] {
  const since = Date.now() - 14 * DAY_MS;
  const recent = p.shorts.flatMap((s) => (s.score.kind === 'scored' && Date.parse(s.published_at) >= since ? [{ s, score: s.score }] : []))
    .sort((a, b) => b.score.ratio - a.score.ratio);
  const line = (what: string, x: (typeof recent)[number] | undefined): string[] => (x
    ? [`${name} ${what} of the last 14 days: "${x.s.title}" with ${fmt(x.score.views)} views at ${x.score.ageHours / 24} days old, ${times(x.score.ratio)} the usual ${fmt(x.score.typical)}.`]
    : []);
  const all: GroupInsight[] = [...p.groups.world, ...p.groups.hook, ...p.groups.length, ...p.groups.time].filter((g) => g.signal === 'early' || g.signal === 'consistent');
  const say = (g: GroupInsight): string => `${name}: "${g.group}" typically gets ${times(g.lift)} the usual views, over ${g.n} videos (${g.signal === 'consistent' ? 'consistent' : 'early signal, may be chance'}).`;
  const good = all.filter((g) => g.lift > 1).sort((a, b) => b.lift - a.lift).slice(0, 2);
  const bad = all.filter((g) => g.lift < 1).sort((a, b) => a.lift - b.lift).slice(0, 2);
  return [...line('best', recent[0]), ...(recent.length > 1 ? line('weakest', recent.at(-1)) : []), ...good.map(say), ...bad.map(say)];
}

export function reportFacts(): string[] {
  const out: string[] = [];
  for (const c of db.prepare('SELECT id FROM channels').all()) {
    const id = str(c.id, 'id');
    out.push(weekLine('YouTube views', 'SELECT COUNT(*) AS n, SUM(views) AS total FROM daily_metrics WHERE channel_id = ? AND day BETWEEN ? AND ?', [id]));
    out.push(weekLine('YouTube net subscribers', 'SELECT COUNT(*) AS n, SUM(subs_gained - subs_lost) AS total FROM daily_metrics WHERE channel_id = ? AND day BETWEEN ? AND ?', [id]));
  }
  for (const a of db.prepare('SELECT id FROM ig_accounts').all()) {
    out.push(weekLine('Instagram views', 'SELECT COUNT(views) AS n, SUM(views) AS total FROM ig_daily WHERE account_id = ? AND day BETWEEN ? AND ?', [str(a.id, 'id')]));
  }
  const all = insights();
  return [...out, ...shortsLines('YouTube', all.youtube), ...shortsLines('Instagram', all.instagram)];
}

/** True when every number in `text` also appears in the facts. */
export function numbersMatch(text: string, facts: readonly string[]): boolean {
  const numbers = (s: string): string[] => (s.replace(/(\d),(?=\d{3})/g, '$1').match(/\d+(?:\.\d+)?/g) ?? []).map((n) => String(Number(n)));
  const known = new Set(facts.flatMap(numbers));
  return numbers(text).every((n) => known.has(n));
}

export function askOmniRoute(prompt: string): Promise<string | null> {
  const script = process.env.OMNIROUTE_ASK || join(homedir(), 'omniroute-claude', 'ask.ps1');
  if (process.platform !== 'win32' || !existsSync(script)) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile('powershell', ['-NoProfile', '-File', script, prompt], { timeout: 240_000, windowsHide: true }, (err, out) => {
      if (err) console.log(`[omniroute] did not answer (${err.killed ? 'timed out' : `exit ${err.code}`})`);
      resolve(err ? null : out.trim() || null);
    });
  });
}

let writing: Promise<Report> | null = null;

/** Builds and stores this week's report. Concurrent callers share one run. */
export function writeReport(): Promise<Report> {
  writing ??= build().finally(() => { writing = null; });
  return writing;
}

async function build(): Promise<Report> {
  const facts = reportFacts();
  // Quotes would be eaten by the PowerShell command line, and its code page turns dashes and ellipses into "?".
  const prompt = [
    'Write a weekly report for a small creator of short videos, using ONLY the facts below. Plain text, no markdown, at most 130 words.',
    'Three short paragraphs starting with Wins:, Losses: and Try next:. Copy numbers exactly and never add, round or calculate one.',
    'Call early signals early. Do not claim a cause. Suggest only things the facts support. Facts:', ...facts,
    'End of facts. Now write the report, starting with Wins:',
  ].join(' ').replaceAll('"', "'").replaceAll('–', '-').replaceAll('…', '...');
  // OmniRoute rotates models, and some answer something else entirely, so a bad answer gets two more tries.
  let text: string | null = null;
  for (let attempt = 1; attempt <= 3 && !text; attempt++) {
    const answer = await askOmniRoute(prompt);
    if (!answer) continue;
    const problem = !/wins:/i.test(answer) || answer.length > 2000 ? 'not a report' : numbersMatch(answer, facts) ? null : 'a number is not in the facts';
    if (problem) console.log(`[report] OmniRoute answer ${attempt} rejected: ${problem}`);
    else text = answer;
  }
  const report: Report = { week: weekOf(), created_at: new Date().toISOString(), facts, text, source: text ? 'omniroute' : 'numbers' };
  db.prepare('INSERT OR REPLACE INTO weekly_reports (week, created_at, facts, text, source) VALUES (?, ?, ?, ?, ?)')
    .run(report.week, report.created_at, JSON.stringify(facts), text, report.source);
  return report;
}

export function latestReport(): Report | null {
  const r = db.prepare('SELECT week, created_at, facts, text, source FROM weekly_reports ORDER BY week DESC LIMIT 1').get();
  if (!r) return null;
  const facts: unknown = JSON.parse(str(r.facts, 'facts'));
  return {
    week: str(r.week, 'week'), created_at: str(r.created_at, 'created_at'), facts: isArray(facts) ? facts.filter((f) => typeof f === 'string') : [],
    text: typeof r.text === 'string' ? r.text : null, source: r.source === 'omniroute' ? 'omniroute' : 'numbers',
  };
}

export const reportDue = (): boolean => latestReport()?.week !== weekOf();
