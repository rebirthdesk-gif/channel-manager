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
  publishedAt: string;
  thumbnail: string | null;
  views: number;
  likes: number;
  comments: number;
};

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
  if (ids.length === 0) return [];

  const json = await get(`${DATA_API}/videos?part=snippet,statistics&id=${ids.join(',')}`, token);
  return records(json.items).map((v) => {
    const snippet = rec(v.snippet);
    const stats = rec(v.statistics);
    return {
      id: str(v.id, 'video.id'),
      title: str(snippet.title, 'video.title'),
      publishedAt: str(snippet.publishedAt, 'video.publishedAt'),
      thumbnail: optStr(rec(rec(snippet.thumbnails).medium).url),
      views: int(stats.viewCount, 0),
      likes: int(stats.likeCount, 0),
      comments: int(stats.commentCount, 0),
    };
  });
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
