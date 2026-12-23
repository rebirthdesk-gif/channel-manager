import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { env } from './env.ts';

mkdirSync(dirname(env.dbPath), { recursive: true });

export const db = new DatabaseSync(env.dbPath);

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS channels (
  id               TEXT PRIMARY KEY,
  title            TEXT NOT NULL,
  handle           TEXT,
  thumbnail        TEXT,
  uploads_playlist TEXT NOT NULL,
  refresh_token    TEXT NOT NULL,
  added_at         TEXT NOT NULL DEFAULT (datetime('now')),
  last_synced_at   TEXT,
  last_error       TEXT
);

-- Public counters, one row per channel per local day.
CREATE TABLE IF NOT EXISTS channel_snapshots (
  channel_id  TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  day         TEXT NOT NULL,
  subscribers INTEGER,          -- NULL when the channel hides its count
  views       INTEGER NOT NULL,
  videos      INTEGER NOT NULL,
  PRIMARY KEY (channel_id, day)
);

-- YouTube Analytics per-day report (lags real time by ~2-3 days).
CREATE TABLE IF NOT EXISTS daily_metrics (
  channel_id        TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  day               TEXT NOT NULL,
  views             INTEGER NOT NULL,
  minutes_watched   INTEGER NOT NULL,
  avg_view_duration INTEGER NOT NULL,
  subs_gained       INTEGER NOT NULL,
  subs_lost         INTEGER NOT NULL,
  likes             INTEGER NOT NULL,
  comments          INTEGER NOT NULL,
  shares            INTEGER NOT NULL,
  PRIMARY KEY (channel_id, day)
);

CREATE TABLE IF NOT EXISTS videos (
  id           TEXT PRIMARY KEY,
  channel_id   TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  published_at TEXT NOT NULL,
  thumbnail    TEXT
);

CREATE TABLE IF NOT EXISTS video_snapshots (
  video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  day      TEXT NOT NULL,
  views    INTEGER NOT NULL,
  likes    INTEGER NOT NULL,
  comments INTEGER NOT NULL,
  PRIMARY KEY (video_id, day)
);

CREATE TABLE IF NOT EXISTS alerts (
  id         INTEGER PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  ref        TEXT NOT NULL,     -- the day the alert is about; dedupes repeat syncs
  message    TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  seen       INTEGER NOT NULL DEFAULT 0,
  UNIQUE (channel_id, kind, ref)
);

-- Instagram (phase 2): professional accounts via Instagram API with Instagram Login.
CREATE TABLE IF NOT EXISTS ig_accounts (
  id                 TEXT PRIMARY KEY,   -- Instagram professional account id (user_id)
  username           TEXT NOT NULL,
  name               TEXT,
  account_type       TEXT,
  picture            TEXT,
  access_token       TEXT NOT NULL,      -- long-lived (60 days), refreshed daily
  token_refreshed_at TEXT NOT NULL DEFAULT (datetime('now')),
  added_at           TEXT NOT NULL DEFAULT (datetime('now')),
  last_synced_at     TEXT,
  last_error         TEXT
);

CREATE TABLE IF NOT EXISTS ig_snapshots (
  account_id  TEXT NOT NULL REFERENCES ig_accounts(id) ON DELETE CASCADE,
  day         TEXT NOT NULL,
  followers   INTEGER NOT NULL,
  follows     INTEGER NOT NULL,
  media_count INTEGER NOT NULL,
  PRIMARY KEY (account_id, day)
);

-- Account insights per day (total_value over that day). NULL = metric not available for this account.
CREATE TABLE IF NOT EXISTS ig_daily (
  account_id         TEXT NOT NULL REFERENCES ig_accounts(id) ON DELETE CASCADE,
  day                TEXT NOT NULL,
  views              INTEGER,
  reach              INTEGER,
  accounts_engaged   INTEGER,
  total_interactions INTEGER,
  likes              INTEGER,
  comments           INTEGER,
  shares             INTEGER,
  saves              INTEGER,
  profile_links_taps INTEGER,
  PRIMARY KEY (account_id, day)
);

CREATE TABLE IF NOT EXISTS ig_media (
  id           TEXT PRIMARY KEY,
  account_id   TEXT NOT NULL REFERENCES ig_accounts(id) ON DELETE CASCADE,
  caption      TEXT,
  media_type   TEXT NOT NULL,
  product_type TEXT,
  permalink    TEXT,
  thumbnail    TEXT,
  posted_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ig_media_snapshots (
  media_id TEXT NOT NULL REFERENCES ig_media(id) ON DELETE CASCADE,
  day      TEXT NOT NULL,
  likes    INTEGER NOT NULL,
  comments INTEGER NOT NULL,
  views    INTEGER,
  reach    INTEGER,
  saves    INTEGER,
  shares   INTEGER,
  PRIMARY KEY (media_id, day)
);

-- Facebook Pages (phase 2b). Page tokens derived from a long-lived user token do not expire.
CREATE TABLE IF NOT EXISTS fb_pages (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  category       TEXT,
  picture        TEXT,
  access_token   TEXT NOT NULL,
  ig_account_id  TEXT,
  added_at       TEXT NOT NULL DEFAULT (datetime('now')),
  last_synced_at TEXT,
  last_error     TEXT
);

CREATE TABLE IF NOT EXISTS fb_snapshots (
  page_id   TEXT NOT NULL REFERENCES fb_pages(id) ON DELETE CASCADE,
  day       TEXT NOT NULL,
  followers INTEGER,
  fans      INTEGER,
  PRIMARY KEY (page_id, day)
);

-- Long format: Meta renames and retires Page metrics often, so no column per metric.
CREATE TABLE IF NOT EXISTS fb_daily (
  page_id TEXT NOT NULL REFERENCES fb_pages(id) ON DELETE CASCADE,
  day     TEXT NOT NULL,
  metric  TEXT NOT NULL,
  value   INTEGER NOT NULL,
  PRIMARY KEY (page_id, day, metric)
);

CREATE TABLE IF NOT EXISTS fb_posts (
  id         TEXT PRIMARY KEY,
  page_id    TEXT NOT NULL REFERENCES fb_pages(id) ON DELETE CASCADE,
  message    TEXT,
  permalink  TEXT,
  picture    TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS fb_post_snapshots (
  post_id   TEXT NOT NULL REFERENCES fb_posts(id) ON DELETE CASCADE,
  day       TEXT NOT NULL,
  reactions INTEGER NOT NULL,
  comments  INTEGER NOT NULL,
  shares    INTEGER NOT NULL,
  PRIMARY KEY (post_id, day)
);

CREATE TABLE IF NOT EXISTS fb_alerts (
  id         INTEGER PRIMARY KEY,
  page_id    TEXT NOT NULL REFERENCES fb_pages(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  ref        TEXT NOT NULL,
  message    TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  seen       INTEGER NOT NULL DEFAULT 0,
  UNIQUE (page_id, kind, ref)
);

-- TikTok (Display API). No daily insights exist, so daily changes are derived from snapshots.
CREATE TABLE IF NOT EXISTS tt_accounts (
  id                 TEXT PRIMARY KEY,   -- open_id
  display_name       TEXT NOT NULL,
  username           TEXT,
  avatar             TEXT,
  access_token       TEXT NOT NULL,
  access_expires_at  INTEGER NOT NULL,   -- ms epoch
  refresh_token      TEXT NOT NULL,      -- rotates on every refresh
  refresh_expires_at INTEGER NOT NULL,
  added_at           TEXT NOT NULL DEFAULT (datetime('now')),
  last_synced_at     TEXT,
  last_error         TEXT
);

CREATE TABLE IF NOT EXISTS tt_snapshots (
  account_id TEXT NOT NULL REFERENCES tt_accounts(id) ON DELETE CASCADE,
  day        TEXT NOT NULL,
  followers  INTEGER,
  following  INTEGER,
  likes      INTEGER,
  videos     INTEGER,
  PRIMARY KEY (account_id, day)
);

CREATE TABLE IF NOT EXISTS tt_videos (
  id         TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES tt_accounts(id) ON DELETE CASCADE,
  title      TEXT,
  cover      TEXT,
  share_url  TEXT,
  duration   INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tt_video_snapshots (
  video_id TEXT NOT NULL REFERENCES tt_videos(id) ON DELETE CASCADE,
  day      TEXT NOT NULL,
  views    INTEGER NOT NULL,
  likes    INTEGER NOT NULL,
  comments INTEGER NOT NULL,
  shares   INTEGER NOT NULL,
  PRIMARY KEY (video_id, day)
);

-- Publishing (phase 3). A post is one video going to one or more accounts; each target publishes independently.
CREATE TABLE IF NOT EXISTS posts (
  id           INTEGER PRIMARY KEY,
  video_path   TEXT NOT NULL,     -- absolute path on this PC
  title        TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  tags         TEXT NOT NULL DEFAULT '[]',   -- JSON array of strings
  scheduled_at TEXT,              -- ISO UTC; NULL = publish as soon as approved
  approved_at  TEXT,              -- NULL = draft; nothing is uploaded until a person approves
  size_bytes   INTEGER,
  duration_sec REAL,
  width        INTEGER,
  height       INTEGER,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS post_targets (
  id         INTEGER PRIMARY KEY,
  post_id    INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  platform   TEXT NOT NULL,       -- youtube | instagram | facebook | tiktok
  account_id TEXT NOT NULL,
  privacy    TEXT NOT NULL,       -- platform value, e.g. private / unlisted / public, SELF_ONLY
  options    TEXT,                -- JSON TikTokOptions for TikTok targets; NULL elsewhere
  status    TEXT NOT NULL DEFAULT 'draft',  -- draft | waiting | uploading | processing | scheduled | published | failed
  remote_id  TEXT,
  url        TEXT,
  error      TEXT,
  attempts   INTEGER NOT NULL DEFAULT 0,  -- uploads started; drives automatic retries (schedule.ts)
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tt_alerts (
  id         INTEGER PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES tt_accounts(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  ref        TEXT NOT NULL,
  message    TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  seen       INTEGER NOT NULL DEFAULT 0,
  UNIQUE (account_id, kind, ref)
);

CREATE TABLE IF NOT EXISTS ig_alerts (
  id         INTEGER PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES ig_accounts(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  ref        TEXT NOT NULL,
  message    TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  seen       INTEGER NOT NULL DEFAULT 0,
  UNIQUE (account_id, kind, ref)
);
`);

// Added 23 Dec 2026: same-age comparison, retention and the weekly report.
db.exec(`
-- Views at a known moment (epoch ms), hourly while a video is new. platform: youtube | instagram
CREATE TABLE IF NOT EXISTS view_samples (
  platform TEXT NOT NULL,
  video_id TEXT NOT NULL,
  at       INTEGER NOT NULL,
  views    INTEGER NOT NULL,
  PRIMARY KEY (platform, video_id, at)
);
-- Lifetime YouTube Analytics per video (lags 2-3 days).
CREATE TABLE IF NOT EXISTS yt_video_stats (
  video_id      TEXT PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
  views         INTEGER NOT NULL,
  engaged_views INTEGER NOT NULL,
  avg_view_pct  REAL NOT NULL,
  fetched_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Audience retention: watch = audienceWatchRatio at that share of the video (can pass 1 because of replays).
CREATE TABLE IF NOT EXISTS yt_retention (
  video_id   TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  ratio      REAL NOT NULL,
  watch      REAL NOT NULL,
  fetched_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (video_id, ratio)
);
CREATE TABLE IF NOT EXISTS weekly_reports (
  week       TEXT PRIMARY KEY,   -- Monday, local time
  created_at TEXT NOT NULL,
  facts      TEXT NOT NULL,      -- JSON array of strings
  text       TEXT,
  source     TEXT NOT NULL
);
`);

// Comment inbox (comments.ts). seen = shown to you and marked read; your own comments start as seen.
db.exec(`
CREATE TABLE IF NOT EXISTS comments (
  platform   TEXT NOT NULL,
  id         TEXT NOT NULL,
  account_id TEXT NOT NULL,
  parent_id  TEXT,
  post       TEXT NOT NULL,
  post_title TEXT,
  author     TEXT,
  text       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  url        TEXT,
  mine       INTEGER NOT NULL,
  seen       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (platform, id)
);
CREATE TABLE IF NOT EXISTS comment_sync (
  platform   TEXT NOT NULL,
  account_id TEXT NOT NULL,
  last_ok    TEXT,
  error      TEXT,
  PRIMARY KEY (platform, account_id)
);
`);

// Idea backlog (ideas.ts). post_id = the post made from the idea; empty while it is unused.
db.exec(`
CREATE TABLE IF NOT EXISTS ideas (
  id         INTEGER PRIMARY KEY,
  world      TEXT,
  hook       TEXT NOT NULL,
  note       TEXT NOT NULL DEFAULT '',
  source     TEXT NOT NULL,
  post_id    INTEGER REFERENCES posts(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

function addColumn(table: string, column: string, type: string): void {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
}
addColumn('videos', 'privacy', 'TEXT');
addColumn('videos', 'duration_sec', 'REAL');
addColumn('ig_media_snapshots', 'avg_watch_ms', 'INTEGER');
addColumn('ig_media_snapshots', 'skip_rate', 'REAL');
// Added 23 Dec 2026: what livecheck.ts found out. dismissed = the problem text the user already hid.
addColumn('post_targets', 'checked_at', 'TEXT');
addColumn('post_targets', 'problem', 'TEXT');
addColumn('post_targets', 'dismissed', 'TEXT');

// Databases created before post_targets.options existed.
if (!db.prepare('PRAGMA table_info(post_targets)').all().some((c) => c.name === 'options')) {
  db.exec('ALTER TABLE post_targets ADD COLUMN options TEXT');
}
if (!db.prepare('PRAGMA table_info(post_targets)').all().some((c) => c.name === 'attempts')) {
  db.exec('ALTER TABLE post_targets ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0');
}

/** Local calendar date as YYYY-MM-DD, offset by `deltaDays`. */
export function localDay(deltaDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + deltaDays);
  return d.toLocaleDateString('en-CA');
}
