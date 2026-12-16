// Native scheduling: YouTube (publishAt) and Facebook Pages (scheduled_publish_time) can hold an uploaded video
// and publish it themselves, so those targets upload as soon as they're approved and the PC can be off at post time.
// Meta needs more than 10 minutes and allows up to 29 days for Reels; 20 min / 28 days leaves room for the upload.
// YouTube looks only 2 days ahead: an upload costs ~1,600 of the default 10,000 daily quota units, so a long
// queue uploaded at once would fail from about the 7th video. 2 days ≈ 4 uploads at first, then 2 a day.
const DAY_MS = 24 * 60 * 60_000;
const MIN_LEAD_MS = 20 * 60_000;
const MAX_LEAD_MS: Record<string, number> = { youtube: 2 * DAY_MS, facebook: 28 * DAY_MS };

/**
 * True when the platform should schedule this target itself. Only public targets qualify: YouTube's publishAt
 * always ends public, and a Facebook draft has no publish time. Outside the window the worker waits until due.
 */
export function usesNativeSchedule(platform: string, privacy: string, scheduledAt: string | null, now: number): boolean {
  const maxLead = MAX_LEAD_MS[platform];
  if (scheduledAt === null || privacy !== 'public' || maxLead === undefined) return false;
  const lead = Date.parse(scheduledAt) - now;
  return lead >= MIN_LEAD_MS && lead <= maxLead;
}

// Instagram has no native scheduling, so this PC must publish it at the due time. A transient Meta failure
// (rupload ProcessingFailedError, a slow container) used to leave the target 'failed' until someone pressed Retry,
// which put posts live 1-2 days late and, after one Retry session, several at once (posts 12, 13, 21, 23 in Dec 2026).
// Failed Instagram targets are therefore re-queued automatically, twice, with a growing pause.
/** SQLite's datetime('now') text ('YYYY-MM-DD HH:MM:SS', UTC) as epoch ms; null when it isn't a valid date. */
export function parseSqliteUtc(text: string): number | null {
  const ms = Date.parse(`${text.replace(' ', 'T')}Z`);
  return Number.isNaN(ms) ? null : ms;
}

export const MAX_AUTO_ATTEMPTS = 3;
const AUTO_RETRY_DELAY_MS = [10 * 60_000, 30 * 60_000];

/**
 * True when a failed target should go back to 'waiting' by itself. `attempts` counts uploads already made.
 * Never for a failed media_publish (it may have gone live), a missing connection, or a restart interruption.
 * Rows from before attempts were counted have attempts = 0 and are left for a manual Retry.
 */
export function autoRetryDue(platform: string, error: string | null, attempts: number, failedAtMs: number, now: number): boolean {
  if (platform !== 'instagram' || error === null || attempts < 1 || attempts >= MAX_AUTO_ATTEMPTS) return false;
  if (!error.startsWith('Instagram') || error.startsWith('Instagram publish') || error.startsWith('Instagram posting needs')) return false;
  const delay = AUTO_RETRY_DELAY_MS[attempts - 1];
  return delay !== undefined && now - failedAtMs >= delay;
}
