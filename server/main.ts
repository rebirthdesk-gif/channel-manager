import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import {
  dashboard, markAlertsSeen, markFbAlertsSeen, markIgAlertsSeen, markTtAlertsSeen,
  removeChannel, removeFbPage, removeIgAccount, removeTtAccount,
} from './dashboard.ts';
import { checkComments, inbox, markCommentsSeen } from './comments.ts';
import { connectFacebook } from './facebook.ts';
import { finishTikTokLogin, tiktokAuthUrl } from './tiktok.ts';
import { approvePost, createDraft, deleteDraft, listPosts, postTargets, queueStats, retryPost, startPostWorker } from './posting.ts';
import { env, rootDir } from './env.ts';
import { authUrl, cacheAccessToken, consumeState, exchangeCode } from './google.ts';
import { connectInstagram } from './instagram.ts';
import { checkPosts, dismissProblem, openProblems } from './livecheck.ts';
import { addIdea, deleteIdea, linkIdea, listIdeas, suggestIdeas } from './ideas.ts';
import { insights, retentionCurve } from './insights.ts';
import { isRecord, rec } from './json.ts';
import { tiktokCreatorInfo } from './publishers.ts';
import { latestReport, reportDue, writeReport } from './report.ts';
import { sampleRecent } from './samples.ts';
import { needsSync, saveChannel, syncAll } from './sync.ts';
import { fetchMyChannel } from './youtube.ts';

const publicDir = join(rootDir, 'public');
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

const base = new URL(env.baseUrl);
const allowedHosts = new Set([base.host, `localhost:${env.port}`, `127.0.0.1:${env.port}`]);
const allowedOrigins = new Set([...allowedHosts].map((h) => `${base.protocol}//${h}`));

function send(res: ServerResponse, status: number, body: string, type = 'text/plain; charset=utf-8'): void {
  res.writeHead(status, {
    'Content-Type': type,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' https: data:; style-src 'self'; script-src 'self'",
  });
  res.end(body);
}

const json = (res: ServerResponse, status: number, data: unknown): void =>
  send(res, status, JSON.stringify(data), 'application/json; charset=utf-8');

function redirect(res: ServerResponse, location: string): void {
  res.writeHead(302, { Location: location });
  res.end();
}

async function readJson(req: IncomingMessage, limit = 10_000): Promise<unknown> {
  let body = '';
  for await (const chunk of req) {
    body += String(chunk);
    if (body.length > limit) return null; // treated as an invalid request
  }
  try {
    const parsed: unknown = JSON.parse(body);
    return parsed;
  } catch {
    return null;
  }
}

async function serveStatic(res: ServerResponse, pathname: string): Promise<void> {
  const file = normalize(join(publicDir, pathname === '/' ? 'index.html' : pathname));
  if (!file.startsWith(publicDir + sep)) return send(res, 404, 'Not found');
  try {
    send(res, 200, await readFile(file, 'utf8'), MIME[extname(file)] ?? 'application/octet-stream');
  } catch {
    send(res, 404, 'Not found');
  }
}

async function handleOAuthCallback(res: ServerResponse, url: URL): Promise<void> {
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state') ?? '';
  if (url.searchParams.get('error')) return redirect(res, `/?error=${encodeURIComponent('Sign-in was cancelled.')}`);
  if (!code || !consumeState(state)) return send(res, 400, 'Invalid or expired sign-in attempt. Go back and try again.');

  const tokens = await exchangeCode(code);
  if (!tokens.refreshToken) throw new Error('Google did not return a refresh token. Remove the app at myaccount.google.com/permissions and connect again.');
  cacheAccessToken(tokens.refreshToken, tokens);
  saveChannel(await fetchMyChannel(tokens.accessToken), tokens.refreshToken);
  syncAll().catch((err: unknown) => console.error('[sync] crashed', err)); // first sync runs in the background; the dashboard shows progress
  checkComments().catch((err: unknown) => console.error('[comments]', err));
  redirect(res, '/?connected=1');
}

async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // Reject DNS-rebinding requests and cross-site writes.
  if (!allowedHosts.has(req.headers.host ?? '')) return send(res, 421, 'Unknown host');
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'HEAD' && !allowedOrigins.has(req.headers.origin ?? '')) {
    return send(res, 403, 'Cross-origin request blocked');
  }

  const url = new URL(req.url ?? '/', env.baseUrl);
  const path = url.pathname;
  const channelRoute = /^\/api\/channels\/([\w-]+)(\/alerts\/seen)?$/.exec(path);
  const igRoute = /^\/api\/instagram\/([\w-]+)(\/alerts\/seen)?$/.exec(path);

  if (method === 'POST' && path === '/api/instagram/connect') {
    const body = await readJson(req);
    const token = isRecord(body) && typeof body.token === 'string' ? body.token : '';
    const accountId = isRecord(body) && typeof body.accountId === 'string' ? body.accountId : '';
    try {
      const username = await connectInstagram(token, accountId);
      syncAll().catch((err: unknown) => console.error('[sync] crashed', err)); // first Instagram sync (30-day backfill) runs in the background
      return json(res, 200, { username });
    } catch (err) {
      return json(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
  }
  // ---- Publishing (phase 3). Drafts are created by the UI or by Claude; a person approves before anything uploads.
  const postRoute = /^\/api\/posts\/(\d+)(\/approve|\/retry)?$/.exec(path);
  if (method === 'GET' && path === '/api/health') return json(res, 200, { ok: true, uptime_s: Math.round(process.uptime()), queue: queueStats(), problems: openProblems().length });
  if (method === 'GET' && path === '/api/post-targets') return json(res, 200, postTargets());
  if (method === 'GET' && path === '/api/tiktok/creator-info') {
    const accountId = url.searchParams.get('account_id');
    if (!accountId) return json(res, 400, { error: 'account_id is required.' });
    try {
      return json(res, 200, await tiktokCreatorInfo(accountId));
    } catch (err) {
      return json(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
  }
  if (method === 'GET' && path === '/api/posts') return json(res, 200, await listPosts());
  if (method === 'POST' && path === '/api/posts') {
    try {
      return json(res, 201, { id: await createDraft(await readJson(req, 100_000)) });
    } catch (err) {
      return json(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
  }
  if (method === 'GET' && path === '/api/comments') return json(res, 200, inbox());
  if (method === 'POST' && path === '/api/comments/check') {
    await checkComments();
    return json(res, 200, inbox());
  }
  if (method === 'POST' && path === '/api/comments/seen') {
    const { keys } = rec(await readJson(req, 100_000));
    if (!Array.isArray(keys)) return json(res, 400, { error: 'keys must be a list' });
    markCommentsSeen(keys.filter((k) => typeof k === 'string'));
    return json(res, 200, { ok: true });
  }
  if (method === 'GET' && path === '/api/ideas') return json(res, 200, listIdeas());
  if (method === 'POST' && path === '/api/ideas') {
    try {
      return json(res, 201, { id: addIdea(await readJson(req)) });
    } catch (err) {
      return json(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
  }
  if (method === 'POST' && path === '/api/ideas/suggest') {
    try {
      return json(res, 200, await suggestIdeas());
    } catch (err) {
      return json(res, 502, { error: err instanceof Error ? err.message : String(err) });
    }
  }
  const ideaRoute = /^\/api\/ideas\/(\d+)$/.exec(path);
  if (ideaRoute?.[1]) {
    const id = Number(ideaRoute[1]);
    if (method === 'DELETE') return json(res, deleteIdea(id) ? 200 : 404, { ok: true });
    if (method === 'POST') {
      const { post_id: postId } = rec(await readJson(req));
      if (postId !== null && !Number.isInteger(postId)) return json(res, 400, { error: 'post_id must be a post number or null' });
      return json(res, linkIdea(id, typeof postId === 'number' ? postId : null) ? 200 : 404, { ok: true });
    }
  }
  const dismissRoute = /^\/api\/post-targets\/(\d+)\/dismiss$/.exec(path);
  if (method === 'POST' && dismissRoute?.[1]) return json(res, dismissProblem(Number(dismissRoute[1])) ? 200 : 404, { ok: true });
  if (postRoute?.[1]) {
    const id = Number(postRoute[1]);
    if (method === 'POST' && postRoute[2] === '/approve') {
      const body = await readJson(req);
      const result = await approvePost(id, isRecord(body) && body.force === true);
      return json(res, result.ok ? 200 : 409, result);
    }
    if (method === 'POST' && postRoute[2] === '/retry') return json(res, 200, { retried: retryPost(id) });
    if (method === 'DELETE' && !postRoute[2]) return json(res, deleteDraft(id) ? 200 : 409, { ok: true });
  }

  if (method === 'GET' && path === '/auth/tiktok') {
    try {
      return redirect(res, tiktokAuthUrl());
    } catch (err) {
      return redirect(res, `/?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}#/add`);
    }
  }
  if (method === 'GET' && path === '/tiktok/callback/') {
    const code = url.searchParams.get('code');
    if (url.searchParams.get('error') || !code) {
      return redirect(res, `/?error=${encodeURIComponent(url.searchParams.get('error_description') ?? 'TikTok sign-in was cancelled.')}#/add`);
    }
    try {
      const name = await finishTikTokLogin(code, url.searchParams.get('state') ?? '');
      syncAll().catch((err: unknown) => console.error('[sync] crashed', err));
      return redirect(res, `/?connected=${encodeURIComponent(name)}`);
    } catch (err) {
      return redirect(res, `/?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}#/add`);
    }
  }
  const ttRoute = /^\/api\/tiktok\/([\w.-]+)(\/alerts\/seen)?$/.exec(path);
  if (ttRoute?.[1]) {
    if (ttRoute[2] && method === 'POST') {
      markTtAlertsSeen(ttRoute[1]);
      return json(res, 200, { ok: true });
    }
    if (!ttRoute[2] && method === 'DELETE') return json(res, removeTtAccount(ttRoute[1]) ? 200 : 404, { ok: true });
  }
  const fbRoute = /^\/api\/facebook\/([\w-]+)(\/alerts\/seen)?$/.exec(path);
  if (method === 'POST' && path === '/api/facebook/connect') {
    const body = await readJson(req);
    const token = isRecord(body) && typeof body.token === 'string' ? body.token : '';
    try {
      const pageId = isRecord(body) && typeof body.pageId === 'string' ? body.pageId : '';
      const result = await connectFacebook(token, pageId);
      syncAll().catch((err: unknown) => console.error('[sync] crashed', err)); // first sync (30-day backfill) runs in the background
      return json(res, 200, result);
    } catch (err) {
      return json(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
  }
  if (fbRoute?.[1] && fbRoute[1] !== 'connect') {
    if (fbRoute[2] && method === 'POST') {
      markFbAlertsSeen(fbRoute[1]);
      return json(res, 200, { ok: true });
    }
    if (!fbRoute[2] && method === 'DELETE') return json(res, removeFbPage(fbRoute[1]) ? 200 : 404, { ok: true });
  }
  if (igRoute?.[1] && igRoute[1] !== 'connect') {
    if (igRoute[2] && method === 'POST') {
      markIgAlertsSeen(igRoute[1]);
      return json(res, 200, { ok: true });
    }
    if (!igRoute[2] && method === 'DELETE') return json(res, removeIgAccount(igRoute[1]) ? 200 : 404, { ok: true });
  }

  if (method === 'GET' && path === '/api/insights') return json(res, 200, insights());
  const curveRoute = /^\/api\/retention\/([\w-]+)$/.exec(path);
  if (method === 'GET' && curveRoute?.[1]) return json(res, 200, retentionCurve(curveRoute[1]));
  if (method === 'GET' && path === '/api/report') return json(res, 200, latestReport());
  if (method === 'POST' && path === '/api/report') return json(res, 200, await writeReport());

  if (method === 'GET' && path === '/auth/google') return redirect(res, authUrl());
  if (method === 'GET' && path === '/oauth/callback') return handleOAuthCallback(res, url);
  if (method === 'GET' && path === '/api/dashboard') return json(res, 200, dashboard());
  if (method === 'POST' && path === '/api/sync') return json(res, 200, await syncAll());
  if (channelRoute?.[1] && channelRoute[2] && method === 'POST') {
    markAlertsSeen(channelRoute[1]);
    return json(res, 200, { ok: true });
  }
  if (channelRoute?.[1] && !channelRoute[2] && method === 'DELETE') {
    return json(res, removeChannel(channelRoute[1]) ? 200 : 404, { ok: true });
  }
  if (path.startsWith('/api/')) return json(res, 404, { error: 'Not found' });
  if (method === 'GET') return serveStatic(res, path);
  send(res, 405, 'Method not allowed');
}

const server = createServer((req, res) => {
  route(req, res).catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[http] ${req.method} ${req.url}: ${message}`);
    if (!res.headersSent) json(res, 500, { error: message });
  });
});

// Background jobs start only once the port is ours: a second copy (e.g. the logon task while one is
// already running) must not touch the DB, or it would mark the first copy's live uploads as failed.
server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code !== 'EADDRINUSE') throw err;
  console.log(`Channel Manager is already running on port ${env.port}; this copy is exiting.`);
  process.exit(0);
});
server.listen(env.port, env.host, () => {
  console.log(`Channel Manager running at ${env.baseUrl}`);
  hourly();
  setInterval(hourly, 60 * 60_000);
  startPostWorker();
  const check = (): void => { checkPosts().catch((err: unknown) => console.error('[check]', err)); };
  check();
  setInterval(check, 5 * 60_000);
});

function hourly(): void {
  scheduledSync();
  sampleRecent().catch((err: unknown) => console.error('[sample]', err));
  checkComments().catch((err: unknown) => console.error('[comments]', err));
  if (!needsSync()) weeklyReport();
}

/** Once a week, after a sync attempt: one broken account must not hold it back. */
function weeklyReport(): void {
  if (reportDue()) writeReport().catch((err: unknown) => console.error('[report]', err));
}

// Daily snapshot: check hourly, sync once per local day (and right away on startup if due).
// One failing account keeps needsSync() true all day; without this gap every account re-synced hourly.
let lastAutoSync = 0;
function scheduledSync(): void {
  if (needsSync() && Date.now() - lastAutoSync >= 6 * 60 * 60_000) {
    lastAutoSync = Date.now();
    syncAll()
      .then((r) => console.log(`[sync] done: ${r.synced} synced, ${r.failed} failed`))
      .catch((err: unknown) => console.error('[sync] crashed', err))
      .finally(weeklyReport);
  }
}
