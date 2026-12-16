// One publisher per platform. Each uploads a local video with the account's stored token and returns the live post.
// Facts come from the official docs checked 2026-12-03 (YouTube resumable upload, Instagram resumable Reels,
// Facebook Page Reels / videos, TikTok Content Posting API Direct Post).
import { openAsBlob } from 'node:fs';
import { open } from 'node:fs/promises';
import { extname } from 'node:path';
import { db } from './db.ts';
import { accessTokenFor } from './google.ts';
import { describeError, int, isRecord, optStr, rec, str } from './json.ts';
import { tiktokAccessToken } from './tiktok.ts';

export type Platform = 'youtube' | 'instagram' | 'facebook' | 'tiktok';
/** Choices TikTok's posting rules require the creator to make per post. Interactions default to off. */
export type TikTokOptions = { allowComment: boolean; allowDuet: boolean; allowStitch: boolean; brandOrganic: boolean; brandedContent: boolean };
export const NO_TIKTOK_OPTIONS: TikTokOptions = { allowComment: false, allowDuet: false, allowStitch: false, brandOrganic: false, brandedContent: false };
export type PublishContext = {
  accountId: string;
  privacy: string;
  videoPath: string;
  sizeBytes: number;
  durationSec: number | null;
  title: string;
  description: string;
  tags: string[];
  /** ISO time for the platform to publish at (YouTube/Facebook only, see schedule.ts); null = publish now. */
  publishAt: string | null;
  tiktok: TikTokOptions;
  onProcessing: (remoteId: string) => void;
};
type Published = { remoteId: string; url: string };

const GRAPH = 'https://graph.facebook.com/v27.0';
const mime = (path: string): string => (extname(path).toLowerCase() === '.mov' ? 'video/quicktime' : 'video/mp4');
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const hashtags = (tags: string[]): string => tags.map((t) => `#${t.replace(/[^\p{L}\p{N}_]/gu, '')}`).filter((t) => t.length > 1).join(' ');
const caption = (c: PublishContext): string => [c.title, c.description, hashtags(c.tags)].filter(Boolean).join('\n\n');

function safeJson(text: string): unknown {
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { error: text.slice(0, 300) };
  }
}

/** Meta and Google report failures as a non-2xx status or an `error` object. */
async function jsonOrThrow(res: Response, what: string): Promise<Record<string, unknown>> {
  const body = safeJson(await res.text());
  if (!res.ok || !isRecord(body) || isRecord(body.error)) throw new Error(`${what} failed (${res.status}): ${describeError(body)}`);
  return body;
}

function tokenFor(table: 'channels' | 'ig_accounts' | 'fb_pages', column: string, id: string): string {
  return str(db.prepare(`SELECT ${column} AS t FROM ${table} WHERE id = ?`).get(id)?.t, `${table} token`);
}

// ---------- YouTube: resumable upload (one PUT of the whole file) ----------
async function youtube(c: PublishContext): Promise<Published> {
  const token = await accessTokenFor(tokenFor('channels', 'refresh_token', c.accountId));
  const init = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Length': String(c.sizeBytes),
      'X-Upload-Content-Type': mime(c.videoPath),
    },
    body: JSON.stringify({
      snippet: { title: c.title.replace(/[<>]/g, ''), description: c.description, tags: c.tags },
      // publishAt only works on a private video: YouTube flips it to public at that time.
      status: c.publishAt
        ? { privacyStatus: 'private', publishAt: c.publishAt, selfDeclaredMadeForKids: false }
        : { privacyStatus: c.privacy, selfDeclaredMadeForKids: false },
    }),
  });
  if (!init.ok) {
    const err = await init.text();
    if (init.status === 403 && /insufficient/i.test(err)) throw new Error('YouTube upload permission missing. Reconnect this channel (+ Add account → Connect with Google) to grant it.');
    throw new Error(`YouTube upload start failed (${init.status}): ${describeError(safeJson(err))}`);
  }
  const session = init.headers.get('location');
  if (!session) throw new Error('YouTube did not return an upload session.');
  const put = await fetch(session, {
    method: 'PUT',
    headers: { 'Content-Type': mime(c.videoPath), 'Content-Length': String(c.sizeBytes) },
    body: await openAsBlob(c.videoPath),
  });
  const video = await jsonOrThrow(put, 'YouTube upload');
  const id = str(video.id, 'video id');
  return { remoteId: id, url: `https://www.youtube.com/watch?v=${id}` };
}

// ---------- Instagram: resumable Reels container → rupload → poll → publish ----------
/** One attempt: new container, upload the bytes, poll until FINISHED. Returns the container id ready to publish. */
async function igUploadAndProcess(c: PublishContext, token: string): Promise<string> {
  const container = await jsonOrThrow(await fetch(`${GRAPH}/${c.accountId}/media`, {
    method: 'POST',
    body: new URLSearchParams({ media_type: 'REELS', upload_type: 'resumable', caption: caption(c).slice(0, 2200), share_to_feed: 'true', access_token: token }),
  }), 'Instagram container');
  const id = str(container.id, 'container id');
  const uploadUri = optStr(container.uri) ?? `https://rupload.facebook.com/ig-api-upload/v27.0/${id}`;
  // rupload sometimes answers 400 ProcessingFailedError although the bytes arrived and processing
  // still finishes (seen 7 Dec 2026), so a failed upload gets ~3 minutes of status checks before giving up.
  let uploadError: string | null = null;
  try {
    await jsonOrThrow(await fetch(uploadUri, {
      method: 'POST',
      headers: { Authorization: `OAuth ${token}`, offset: '0', file_size: String(c.sizeBytes) },
      body: await openAsBlob(c.videoPath),
    }), 'Instagram upload');
  } catch (e) {
    uploadError = e instanceof Error ? e.message : String(e);
  }
  c.onProcessing(id);
  for (let i = 0; ; i++) { // poll every 30 s for at most ~10 minutes, so one attempt can't hold the single worker longer
    await sleep(30_000);
    const s = await jsonOrThrow(await fetch(`${GRAPH}/${id}?fields=status_code,status&access_token=${encodeURIComponent(token)}`), 'Instagram status');
    const code = optStr(s.status_code);
    if (code === 'FINISHED') return id;
    if (code === 'ERROR' || code === 'EXPIRED') throw new Error(uploadError ?? `Instagram processing ${code}: ${optStr(s.status) ?? 'no detail'}`);
    if (uploadError && i >= 5) throw new Error(`${uploadError} (still not processed after 3 minutes)`);
    if (i >= 19) throw new Error('Instagram is still processing after 10 minutes. Use Retry later.');
  }
}

async function instagram(c: PublishContext): Promise<Published> {
  const token = tokenFor('ig_accounts', 'access_token', c.accountId);
  if (!token.startsWith('EAA')) {
    throw new Error('Instagram posting needs the Facebook connection. Connect your Facebook Page (with instagram_content_publish) and try again.');
  }
  // rupload intermittently answers 400 ProcessingFailedError ("retriable": false) for files that upload fine
  // on another try (posts 7 and 12, 8-9 Dec 2026; same file spec as posts that published). That container is
  // dead, so start over with a fresh one. Nothing is live until media_publish, so a new attempt can't double-post.
  let id = '';
  let lastError = '';
  for (let attempt = 1; attempt <= 2 && !id; attempt++) {
    if (attempt > 1) await sleep(60_000 * attempt);
    try {
      id = await igUploadAndProcess(c, token);
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
      if (lastError.startsWith('Instagram is still processing')) throw e; // may still finish: don't start another
      console.error(`[post] instagram attempt ${attempt} failed: ${lastError}`);
    }
  }
  if (!id) throw new Error(`${lastError} (2 attempts, each with a fresh container)`);
  const published = await jsonOrThrow(await fetch(`${GRAPH}/${c.accountId}/media_publish`, {
    method: 'POST', body: new URLSearchParams({ creation_id: id, access_token: token }),
  }), 'Instagram publish');
  const mediaId = str(published.id, 'media id');
  const link: unknown = await fetch(`${GRAPH}/${mediaId}?fields=permalink&access_token=${encodeURIComponent(token)}`).then((r) => r.json()).catch(() => null);
  return { remoteId: mediaId, url: optStr(rec(link).permalink) ?? 'https://www.instagram.com/' };
}

// ---------- Facebook Page: Reels (≤ 90 s) via start → rupload → finish; longer videos via /videos ----------
async function facebook(c: PublishContext): Promise<Published> {
  const token = tokenFor('fb_pages', 'access_token', c.accountId);
  const draft = c.privacy === 'draft';
  const text = [c.description, hashtags(c.tags)].filter(Boolean).join('\n\n');
  const scheduledTime = c.publishAt && !draft ? String(Math.floor(Date.parse(c.publishAt) / 1000)) : null; // Unix seconds
  if (c.durationSec !== null && c.durationSec <= 90) {
    const start = await jsonOrThrow(await fetch(`${GRAPH}/${c.accountId}/video_reels`, {
      method: 'POST', body: new URLSearchParams({ upload_phase: 'start', access_token: token }),
    }), 'Facebook Reel start');
    const videoId = str(start.video_id, 'video_id');
    await jsonOrThrow(await fetch(str(start.upload_url, 'upload_url'), {
      method: 'POST',
      headers: { Authorization: `OAuth ${token}`, offset: '0', file_size: String(c.sizeBytes) },
      body: await openAsBlob(c.videoPath),
    }), 'Facebook Reel upload');
    await jsonOrThrow(await fetch(`${GRAPH}/${c.accountId}/video_reels`, {
      method: 'POST',
      body: new URLSearchParams({
        upload_phase: 'finish', video_id: videoId, video_state: draft ? 'DRAFT' : scheduledTime ? 'SCHEDULED' : 'PUBLISHED',
        ...(scheduledTime ? { scheduled_publish_time: scheduledTime } : {}), title: c.title, description: text, access_token: token,
      }),
    }), 'Facebook Reel finish');
    return { remoteId: videoId, url: `https://www.facebook.com/reel/${videoId}` };
  }
  const form = new FormData();
  form.set('source', await openAsBlob(c.videoPath, { type: mime(c.videoPath) }), `video${extname(c.videoPath)}`);
  form.set('title', c.title);
  form.set('description', text);
  form.set('published', draft || scheduledTime ? 'false' : 'true');
  if (scheduledTime) form.set('scheduled_publish_time', scheduledTime);
  form.set('access_token', token);
  const video = await jsonOrThrow(await fetch(`https://graph-video.facebook.com/v27.0/${c.accountId}/videos`, { method: 'POST', body: form }), 'Facebook video upload');
  const id = str(video.id, 'video id');
  return { remoteId: id, url: `https://www.facebook.com/${c.accountId}/videos/${id}` };
}

// ---------- TikTok: Direct Post with FILE_UPLOAD chunks, then poll status ----------
async function ttApi(token: string, path: string, body: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(`https://open.tiktokapis.com/v2${path}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=UTF-8' }, body: JSON.stringify(body),
  });
  const json: unknown = await res.json().catch(() => null);
  const code = optStr(rec(rec(json).error).code) ?? (res.ok ? 'ok' : String(res.status));
  if (!res.ok || code !== 'ok') {
    if (code === 'scope_not_authorized') throw new Error('TikTok permission missing (video.upload for drafts, video.publish for direct posts). Reconnect TikTok with + Add account → Connect with TikTok.');
    if (code === 'spam_risk_too_many_pending_share') throw new Error('TikTok allows about 5 pending drafts per 24 hours. Post or delete some drafts in the TikTok app, then Retry.');
    throw new Error(`TikTok ${path} failed: ${code} ${optStr(rec(rec(json).error).message) ?? ''}`.trim());
  }
  return rec(rec(json).data);
}

export type TikTokCreator = {
  nickname: string; username: string | null; avatarUrl: string | null; privacyOptions: string[];
  commentDisabled: boolean; duetDisabled: boolean; stitchDisabled: boolean; maxDurationSec: number;
};

/** Who the video will post as and what they currently allow. TikTok's rules say to show this before every post. */
export async function tiktokCreatorInfo(accountId: string): Promise<TikTokCreator> {
  const d = await ttApi(await tiktokAccessToken(accountId), '/post/publish/creator_info/query/', {});
  return {
    nickname: optStr(d.creator_nickname) ?? '',
    username: optStr(d.creator_username),
    avatarUrl: optStr(d.creator_avatar_url),
    privacyOptions: Array.isArray(d.privacy_level_options) ? d.privacy_level_options.map(String) : [],
    commentDisabled: d.comment_disabled === true,
    duetDisabled: d.duet_disabled === true,
    stitchDisabled: d.stitch_disabled === true,
    maxDurationSec: int(d.max_video_post_duration_sec, 600),
  };
}

async function tiktok(c: PublishContext): Promise<Published> {
  const token = await tiktokAccessToken(c.accountId);
  const api = (path: string, body: unknown): Promise<Record<string, unknown>> => ttApi(token, path, body);
  let creator: TikTokCreator | null = null;

  // DRAFT = "Upload to TikTok": the video lands in the creator's TikTok inbox and they finish the post in the app
  // (any privacy, caption added there). Works while the app is unaudited and the account is public.
  const draft = c.privacy === 'DRAFT';
  if (!draft) {
    // Direct Post: the privacy must be one the creator currently allows (SELF_ONLY until the app is audited).
    creator = await tiktokCreatorInfo(c.accountId);
    const allowed = creator.privacyOptions;
    if (!allowed.includes(c.privacy)) throw new Error(`TikTok won't accept privacy ${c.privacy} right now. Allowed: ${allowed.join(', ') || 'none'}.`);
    if (c.durationSec !== null && c.durationSec > creator.maxDurationSec) throw new Error(`Video is ${Math.round(c.durationSec)}s; this TikTok account allows up to ${creator.maxDurationSec}s.`);
  }
  const o = c.tiktok;

  // ≤ 64 MB goes in one chunk; larger files in 10 MB chunks with the remainder folded into the last one.
  const chunk = c.sizeBytes <= 64_000_000 ? c.sizeBytes : 10_000_000;
  const total = Math.max(1, Math.floor(c.sizeBytes / chunk));
  const source_info = { source: 'FILE_UPLOAD', video_size: c.sizeBytes, chunk_size: chunk, total_chunk_count: total };
  const init = draft
    ? await api('/post/publish/inbox/video/init/', { source_info })
    : await api('/post/publish/video/init/', {
      post_info: {
        title: caption(c).slice(0, 2200), privacy_level: c.privacy,
        // Interactions are what the creator switched on, and never what their TikTok settings turn off.
        disable_comment: !o.allowComment || creator?.commentDisabled === true,
        disable_duet: !o.allowDuet || creator?.duetDisabled === true,
        disable_stitch: !o.allowStitch || creator?.stitchDisabled === true,
        brand_organic_toggle: o.brandOrganic,
        brand_content_toggle: o.brandedContent,
      },
      source_info,
    });
  const publishId = str(init.publish_id, 'publish_id');
  const uploadUrl = str(init.upload_url, 'upload_url');
  const file = await open(c.videoPath, 'r');
  try {
    for (let i = 0; i < total; i++) {
      const first = i * chunk;
      const last = i === total - 1 ? c.sizeBytes - 1 : first + chunk - 1;
      const buf = Buffer.alloc(last - first + 1);
      await file.read(buf, 0, buf.length, first);
      const put = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': mime(c.videoPath), 'Content-Length': String(buf.length), 'Content-Range': `bytes ${first}-${last}/${c.sizeBytes}` },
        body: buf,
      });
      if (put.status !== 201 && put.status !== 206) throw new Error(`TikTok chunk ${i + 1}/${total} upload failed (${put.status}).`);
    }
  } finally {
    await file.close();
  }
  c.onProcessing(publishId);
  for (let i = 0; i < 40; i++) {
    await sleep(15_000);
    const s = await api('/post/publish/status/fetch/', { publish_id: publishId });
    const status = optStr(s.status);
    // Drafts are done once TikTok has delivered them to the inbox; the creator publishes from the app.
    if (draft && status === 'SEND_TO_USER_INBOX') return { remoteId: publishId, url: 'https://www.tiktok.com/' };
    if (status === 'PUBLISH_COMPLETE') {
      const ids = Array.isArray(s.publicaly_available_post_id) ? s.publicaly_available_post_id : [];
      const postId = ids[0] === undefined ? null : String(ids[0]);
      return { remoteId: postId ?? publishId, url: postId ? `https://www.tiktok.com/video/${postId}` : 'https://www.tiktok.com/' };
    }
    if (status === 'FAILED') throw new Error(`TikTok rejected the video: ${optStr(s.fail_reason) ?? 'unknown reason'}`);
  }
  throw new Error('TikTok is still processing after 10 minutes. Check the TikTok app before using Retry: it may still post on its own.');
}

export const PUBLISHERS: Record<Platform, (c: PublishContext) => Promise<Published>> = { youtube, instagram, facebook, tiktok };
