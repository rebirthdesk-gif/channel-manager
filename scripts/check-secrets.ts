// Runs before every commit (.githooks/pre-commit) and stops it when a staged file contains a key, token or private file.
// Prints where the match is and what kind it is, never the value.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const PATTERNS: readonly [name: string, re: RegExp][] = [
  ['Facebook or Instagram token', /\b(?:EAA|IGAA)[A-Za-z0-9]{30,}/],
  ['Google client secret', /GOCSPX-[A-Za-z0-9_-]{10,}/],
  ['Google API key', /AIza[0-9A-Za-z_-]{30,}/],
  ['Google login token', /(?:\b1\/\/0|ya29\.)[A-Za-z0-9_-]{20,}/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{30,}/],
  ['AI service key', /\bsk-[A-Za-z0-9_-]{20,}/],
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY/],
];

export function privateFile(path: string): boolean {
  if (/(^|\/)\.env\.(example|sample|template)$/.test(path)) return false;
  return /(^|\/)\.env(\.|$)|^data\/|\.(db|sqlite3?|pem|key|log)(-shm|-wal)?$/i.test(path);
}

/** Kinds of secret found in `text`. `known` maps a label to a real value in use on this PC. */
export function findSecrets(text: string, known: ReadonlyMap<string, string> = new Map()): string[] {
  const shapes = PATTERNS.filter(([, re]) => re.test(text)).map(([name]) => name);
  return [...shapes, ...[...known].filter(([, value]) => value.length >= 12 && text.includes(value)).map(([name]) => name)];
}

/** The keys this app really uses, so one is caught whatever it looks like. */
function secretsInUse(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const envFile = join(root, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  for (const [k, v] of Object.entries(process.env)) if (v && /^(GOOGLE|TIKTOK)_.*(SECRET|KEY)$/.test(k)) out.set(`your ${k}`, v);
  const dbFile = join(root, 'data', 'channels.db');
  if (!existsSync(dbFile)) return out;
  const db = new DatabaseSync(dbFile, { readOnly: true });
  for (const [table, column] of [['channels', 'refresh_token'], ['ig_accounts', 'access_token'], ['fb_pages', 'access_token'], ['tt_accounts', 'refresh_token'], ['tt_accounts', 'access_token']]) {
    for (const r of db.prepare(`SELECT ${column} AS v FROM ${table}`).all()) if (typeof r.v === 'string') out.set(`a saved login (${table})`, r.v);
  }
  db.close();
  return out;
}

if (import.meta.main) {
  const git = (...args: string[]): string => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const known = secretsInUse(git('rev-parse', '--show-toplevel').trim());
  const files = git('diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z').split('\0').filter(Boolean);
  const problems = files.flatMap((f) => (privateFile(f) ? [`${f}: private file`] : findSecrets(git('show', `:${f}`), known).map((kind) => `${f}: contains ${kind}`)));
  if (problems.length) {
    console.error(['Commit stopped: this would publish something private.', ...problems.map((p) => `  ${p}`), 'Remove it from the commit, then try again.'].join('\n'));
    process.exit(1);
  }
}
