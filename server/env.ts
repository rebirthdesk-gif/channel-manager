import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const rootDir = join(import.meta.dirname, '..');

const envFile = join(rootDir, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}. Copy .env.example to .env and follow docs/SETUP.md.`);
  return value;
}

const port = Number(process.env.PORT ?? '8787');

export const env = {
  googleClientId: required('GOOGLE_CLIENT_ID'),
  googleClientSecret: required('GOOGLE_CLIENT_SECRET'),
  port,
  // Bound to loopback only: the dashboard has no login, and the DB holds OAuth refresh tokens.
  host: process.env.HOST ?? '127.0.0.1',
  baseUrl: (process.env.BASE_URL ?? `http://localhost:${port}`).replace(/\/$/, ''),
  dbPath: process.env.DB_PATH ?? join(rootDir, 'data', 'channels.db'),
  // Optional: TikTok is only offered when both are set (see docs/SETUP.md).
  tiktokClientKey: process.env.TIKTOK_CLIENT_KEY || null,
  tiktokClientSecret: process.env.TIKTOK_CLIENT_SECRET || null,
} as const;
