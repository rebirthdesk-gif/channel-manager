import { describeError, int, isArray, isRecord, optStr, rec, records, str } from './json.ts';

const DATA_API = 'https://www.googleapis.com/youtube/v3';
const ANALYTICS_API = 'https://youtubeanalytics.googleapis.com/v2';

export class YouTubeApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function get(url: string, token: string): Promise<Record<string, unknown>> {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  const json: unknown = await res.json();
  if (!res.ok || !isRecord(json)) {
    throw new YouTubeApiError(`YouTube API ${res.status}: ${describeError(json)}`, res.status);
  }
  return json;
}

export type ChannelInfo = {
  id: string;
  title: string;
  handle: string | null;
  thumbnail: string | null;
  uploadsPlaylist: string;
  subscribers: number | null;
  views: number;
  videos: number;
};

export async function fetchMyChannel(token: string): Promise<ChannelInfo> {
  const json = await get(`${DATA_API}/channels?part=snippet,statistics,contentDetails&mine=true`, token);
  const item = records(json.items)[0];
  if (!item) throw new Error('This Google account has no YouTube channel.');
  const snippet = rec(item.snippet);
  const stats = rec(item.statistics);
  return {
    id: str(item.id, 'channel.id'),
    title: str(snippet.title, 'channel.title'),
    handle: optStr(snippet.customUrl),
    thumbnail: optStr(rec(rec(snippet.thumbnails).default).url),
    uploadsPlaylist: str(rec(rec(item.contentDetails).relatedPlaylists).uploads, 'uploads playlist'),
    subscribers: stats.hiddenSubscriberCount === true ? null : int(stats.subscriberCount),
    views: int(stats.viewCount),
    videos: int(stats.videoCount),
  };
}

export type VideoInfo = {
  id: string;
  title: string;
  /** When it went public, or will: a scheduled video reports its upload time as publishedAt until then. */
  publishedAt: string;
  privacy: string;
  durationSec: number | null;
  thumbnail: string | null;
  views: number;
  likes: number;
  comments: number;
};

/** "PT1M21S" -> 81. */
export function isoSeconds(iso: string | null): number | null {
  const m = /^P(?:(\d+)D)?T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso ?? '');
  return m ? Number(m[1] ?? 0) * 86_400 + Number(m[2] ?? 0) * 3600 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0) : null;
}

/** Current public counters for up to 50 videos. */
export async function fetchVideos(token: string, ids: readonly string[]): Promise<VideoInfo[]> {
  const json = await get(`${DATA_API}/videos?part=snippet,statistics,status,contentDetails&id=${ids.join(',')}`, token);
  return records(json.items).map((v) => {
    const snippet = rec(v.snippet);
    const stats = rec(v.statistics);
    const status = rec(v.status);
    return {
      id: str(v.id, 'video.id'),
      title: str(snippet.title, 'video.title'),
      publishedAt: optStr(status.publishAt) ?? str(snippet.publishedAt, 'video.publishedAt'),
      privacy: str(status.privacyStatus, 'video.privacyStatus'),
      durationSec: isoSeconds(optStr(rec(v.contentDetails).duration)),
      thumbnail: optStr(rec(rec(snippet.thumbnails).medium).url),
      views: int(stats.viewCount, 0),
      likes: int(stats.likeCount, 0),
      comments: int(stats.commentCount, 0),
    };
  });
}

/** The 50 most recent uploads with their current public counters. */
export async function fetchRecentVideos(token: string, uploadsPlaylist: string): Promise<VideoInfo[]> {
  let list: Record<string, unknown>;
  try {
    const params = new URLSearchParams({ part: 'contentDetails', maxResults: '50', playlistId: uploadsPlaylist });
    list = await get(`${DATA_API}/playlistItems?${params}`, token);
  } catch (err) {
    // A channel with no uploads has no uploads playlist yet.
    if (err instanceof YouTubeApiError && err.status === 404) return [];
    throw err;
  }
  const ids = records(list.items)
    .map((i) => optStr(rec(i.contentDetails).videoId))
    .filter((id) => id !== null);
  return ids.length === 0 ? [] : fetchVideos(token, ids);
}

export type DailyMetric = {
  day: string;
  views: number;
  minutesWatched: number;
  avgViewDuration: number;
  subsGained: number;
  subsLost: number;
  likes: number;
  comments: number;
  shares: number;
};

const METRICS = [
  'views',
  'estimatedMinutesWatched',
  'averageViewDuration',
  'subscribersGained',
  'subscribersLost',
  'likes',
  'comments',
  'shares',
] as const;

/** Runs an Analytics report and returns its rows as objects keyed by column name. */
async function report(token: string, params: Record<string, string>): Promise<Record<string, unknown>[]> {
  const json = await get(`${ANALYTICS_API}/reports?${new URLSearchParams({ ids: 'channel==MINE', ...params })}`, token);
  const names = records(json.columnHeaders).map((h) => str(h.name, 'columnHeader.name'));
  return (isArray(json.rows) ? json.rows.filter(isArray) : []).map((row) => Object.fromEntries(names.map((n, i) => [n, row[i]])));
}

function float(u: unknown, what: string): number {
  if (typeof u !== 'number' || !Number.isFinite(u)) throw new Error(`Expected number for ${what}`);
  return u;
}

export type VideoStats = { id: string; views: number; engagedViews: number; avgViewPct: number };

/** Lifetime Analytics per video. engagedViews leaves out plays that never got past the first frame. */
export async function fetchVideoStats(token: string, ids: readonly string[], startDate: string, endDate: string): Promise<VideoStats[]> {
  const rows = await report(token, {
    startDate, endDate, dimensions: 'video', filters: `video==${ids.join(',')}`, metrics: 'views,engagedViews,averageViewPercentage', sort: '-views', maxResults: '200',
  });
  return rows.map((r) => ({ id: str(r.video, 'video'), views: int(r.views), engagedViews: int(r.engagedViews), avgViewPct: float(r.averageViewPercentage, 'averageViewPercentage') }));
}

/** 100-point retention curve for one video; empty while YouTube has too little data. */
export async function fetchRetention(token: string, id: string, startDate: string, endDate: string): Promise<{ ratio: number; watch: number }[]> {
  const rows = await report(token, { startDate, endDate, dimensions: 'elapsedVideoTimeRatio', filters: `video==${id}`, metrics: 'audienceWatchRatio' });
  return rows.map((r) => ({ ratio: float(r.elapsedVideoTimeRatio, 'elapsedVideoTimeRatio'), watch: float(r.audienceWatchRatio, 'audienceWatchRatio') }));
}

export async function fetchDailyMetrics(token: string, startDate: string, endDate: string): Promise<DailyMetric[]> {
  const params = new URLSearchParams({
    ids: 'channel==MINE',
    startDate,
    endDate,
    metrics: METRICS.join(','),
    dimensions: 'day',
    sort: 'day',
  });
  const json = await get(`${ANALYTICS_API}/reports?${params}`, token);
  const headers = records(json.columnHeaders).map((h) => str(h.name, 'columnHeader.name'));
  const rows = isArray(json.rows) ? json.rows.filter(isArray) : [];
  // A missing column would otherwise read as 0 views on every day.
  if (rows.length && !(headers.includes('day') && headers.includes('views'))) {
    throw new Error(`YouTube Analytics returned unexpected columns: ${headers.join(', ')}`);
  }
  return rows.map((row) => {
    const cell = (name: string): unknown => row[headers.indexOf(name)];
    return {
      day: str(cell('day'), 'day'),
      views: int(cell('views'), 0),
      minutesWatched: int(cell('estimatedMinutesWatched'), 0),
      avgViewDuration: int(cell('averageViewDuration'), 0),
      subsGained: int(cell('subscribersGained'), 0),
      subsLost: int(cell('subscribersLost'), 0),
      likes: int(cell('likes'), 0),
      comments: int(cell('comments'), 0),
      shares: int(cell('shares'), 0),
    };
  });
}
