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
