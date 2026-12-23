// @ts-check
// Channel Manager dashboard. Plain ES module, type-checked by tsc via JSDoc.

/** @typedef {{ day: string, views: number, minutes_watched: number, avg_view_duration: number, subs_gained: number, subs_lost: number, likes: number, comments: number, shares: number }} Daily */
/** @typedef {{ day: string, subscribers: number | null, views: number }} Snapshot */
/** @typedef {{ id: string, title: string, published_at: string, thumbnail: string | null, views: number, likes: number, comments: number, snapshot_day: string, tracked_since: string, views_gained: number }} Video */
/** @typedef {{ id: number, kind: string, ref: string, message: string, created_at: string, seen: number }} AlertRow */
/** @typedef {{ id: string, title: string, handle: string | null, thumbnail: string | null, last_synced_at: string | null, last_error: string | null, subscribers: number | null, total_views: number | null, video_count: number | null, snapshot_day: string | null, daily: Daily[], estimated: { day: string, views: number }[], snapshots: Snapshot[], videos: Video[], alerts: AlertRow[] }} Channel */
/** @typedef {{ day: string, views: number | null, reach: number | null, accounts_engaged: number | null, total_interactions: number | null, likes: number | null, comments: number | null, shares: number | null, saves: number | null, profile_links_taps: number | null }} IgDaily */
/** @typedef {{ id: string, caption: string | null, media_type: string, product_type: string | null, permalink: string | null, thumbnail: string | null, posted_at: string, likes: number, comments: number, views: number | null, reach: number | null, saves: number | null, shares: number | null }} IgMedia */
/** @typedef {{ id: string, username: string, name: string | null, account_type: string | null, picture: string | null, last_synced_at: string | null, last_error: string | null, followers: number | null, follows: number | null, media_count: number | null, snapshot_day: string | null, daily: IgDaily[], snapshots: { day: string, followers: number }[], media: IgMedia[], alerts: AlertRow[] }} IgAccount */
/** @typedef {{ day: string } & Record<string, number | string>} FbDaily */
/** @typedef {{ id: string, message: string | null, permalink: string | null, picture: string | null, created_at: string, reactions: number, comments: number, shares: number }} FbPost */
/** @typedef {{ id: string, name: string, category: string | null, picture: string | null, ig_account_id: string | null, last_synced_at: string | null, last_error: string | null, followers: number | null, fans: number | null, snapshot_day: string | null, metrics: string[], daily: FbDaily[], snapshots: { day: string, followers: number }[], posts: FbPost[], alerts: AlertRow[] }} FbPage */
/** @typedef {{ day: string, views: number, span: number, followers: number | null, followerChange: number | null }} TtDaily */
/** @typedef {{ id: string, title: string | null, cover: string | null, share_url: string | null, duration: number | null, created_at: string, views: number, likes: number, comments: number, shares: number, snapshot_day: string, tracked_since: string, views_gained: number }} TtVideo */
/** @typedef {{ id: string, display_name: string, username: string | null, avatar: string | null, last_synced_at: string | null, last_error: string | null, followers: number | null, following: number | null, likes: number | null, video_count: number | null, snapshot_day: string | null, daily: TtDaily[], snapshots: { day: string, followers: number }[], videos: TtVideo[], alerts: AlertRow[] }} TtAccount */
/** @typedef {{ target_id: number, post_id: number, platform: 'youtube' | 'instagram' | 'facebook' | 'tiktok', title: string, problem: string }} Problem */
/** @typedef {{ problems?: Problem[], unseen_comments?: number, final_through: string, ig_final_through: string, fb_final_through: string, channels: Channel[], instagram: IgAccount[], facebook: FbPage[], tiktok_enabled: boolean, tiktok: TtAccount[] }} Dashboard */

const app = document.getElementById('app');

/** @type {Dashboard | null} */
let data = null;
let syncing = false;
/** @type {{ text: string, warn: boolean } | null} */
let notice = null;

// ---------- DOM helpers (textContent only: channel and video titles are untrusted) ----------

/** @typedef {string | number | boolean | null | undefined | ((e: Event) => void)} AttrValue */
/** @typedef {Node | string | null | undefined | false} Child */

/**
 * @param {string} tag
 * @param {Record<string, AttrValue>} [attrs]
 * @param {...Child} children
 * @returns {HTMLElement}
 */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (typeof v === 'function') el.addEventListener(k.replace(/^on/, ''), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
/**
 * @param {string} tag
 * @param {Record<string, string | number>} [attrs]
 * @param {...Node} children
 * @returns {SVGElement}
 */
function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  el.append(...children);
  return el;
}

// ---------- formatting ----------

const fullFmt = new Intl.NumberFormat('en');
const compactFmt = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
/** @param {number | null | undefined} n */
const fmt = (n) => (n === null || n === undefined ? '—' : fullFmt.format(n));
/** @param {number} n */
const compact = (n) => compactFmt.format(n);
/** @param {number} n */
const signed = (n) => (n > 0 ? `+${fmt(n)}` : n < 0 ? `−${fmt(-n)}` : '0');
/** @param {number} sec */
const duration = (sec) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`;
/** @param {string} day */
const shortDate = (day) => new Date(`${day}T00:00:00`).toLocaleDateString('en', { month: 'short', day: 'numeric' });
/** @param {string} iso */
const longDate = (iso) => new Date(iso).toLocaleDateString('en', { year: 'numeric', month: 'short', day: 'numeric' });
/** @param {string} sqliteUtc e.g. "2026-11-29 14:03:00" */
function ago(sqliteUtc) {
  const mins = Math.round((Date.now() - new Date(`${sqliteUtc.replace(' ', 'T')}Z`).getTime()) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  if (mins < 48 * 60) return `${Math.round(mins / 60)}h ago`;
  return `${Math.round(mins / 1440)}d ago`;
}

/**
 * @template T
 * @param {readonly T[]} rows
 * @param {(r: T) => number} f
 */
const sum = (rows, f) => rows.reduce((a, r) => a + f(r), 0);

// ---------- data ----------

/** @param {unknown} u @returns {u is Dashboard} */
function isDashboard(u) {
  return typeof u === 'object' && u !== null
    && 'channels' in u && Array.isArray(u.channels)
    && 'final_through' in u && typeof u.final_through === 'string';
}

/** @param {Response} res */
async function errorText(res) {
  try {
    /** @type {unknown} */
    const body = await res.json();
    if (typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string') return body.error;
  } catch { /* not JSON */ }
  return `Request failed (${res.status})`;
}

let pollTimer = 0;
async function load() {
  try {
    const res = await fetch('/api/dashboard');
    /** @type {unknown} */
    const body = await res.json();
    if (!res.ok || !isDashboard(body)) throw new Error('Could not load dashboard data.');
    // A server started before Instagram support (or a cached response) has no instagram list.
    data = {
      ...body,
      instagram: Array.isArray(body.instagram) ? body.instagram : [],
      ig_final_through: body.ig_final_through ?? body.final_through,
      facebook: Array.isArray(body.facebook) ? body.facebook : [],
      fb_final_through: body.fb_final_through ?? body.final_through,
      tiktok: Array.isArray(body.tiktok) ? body.tiktok : [],
      tiktok_enabled: body.tiktok_enabled === true,
    };
  } catch (err) {
    notice = { text: err instanceof Error ? err.message : String(err), warn: true };
  }
  render();
  // A just-connected channel syncs in the background; poll until it lands.
  clearTimeout(pollTimer);
  const pending = (/** @type {{ last_synced_at: string | null, last_error: string | null }} */ a) => !a.last_synced_at && !a.last_error;
  if (data && [data.channels, data.instagram, data.facebook, data.tiktok].some((list) => list.some(pending))) pollTimer = window.setTimeout(load, 3000);
}

/** @param {SubmitEvent} e */
async function connectFacebook(e) {
  e.preventDefault();
  const form = e.currentTarget;
  if (!(form instanceof HTMLFormElement)) return;
  const input = form.elements.namedItem('fbToken');
  const pageInput = form.elements.namedItem('pageId');
  const button = form.querySelector('button');
  if (!(input instanceof HTMLInputElement)) return;
  if (button) button.disabled = true;
  try {
    const res = await fetch('/api/facebook/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: input.value, pageId: pageInput instanceof HTMLInputElement ? pageInput.value : '' }),
    });
    if (!res.ok) throw new Error(await errorText(res));
    /** @type {unknown} */
    const body = await res.json();
    /** @param {string} key */
    const list = (key) => (typeof body === 'object' && body !== null && key in body && Array.isArray(Reflect.get(body, key))
      ? Reflect.get(body, key).filter((/** @type {unknown} */ x) => typeof x === 'string') : []);
    const pages = list('pages');
    const ig = list('instagram');
    input.value = '';
    notice = {
      text: `Facebook connected: ${pages.join(', ')}.${ig.length ? ` Linked Instagram (@${ig.join(', @')}) now uses this connection too.` : ''} Pulling the last 30 days now.`,
      warn: false,
    };
    location.hash = '#/';
    await load();
  } catch (err) {
    notice = { text: err instanceof Error ? err.message : String(err), warn: true };
    render();
  } finally {
    if (button) button.disabled = false;
  }
}

/** @param {SubmitEvent} e */
async function connectInstagram(e) {
  e.preventDefault();
  const form = e.currentTarget;
  if (!(form instanceof HTMLFormElement)) return;
  const input = form.elements.namedItem('token');
  const idInput = form.elements.namedItem('accountId');
  const button = form.querySelector('button');
  if (!(input instanceof HTMLInputElement)) return;
  if (button) button.disabled = true;
  try {
    const res = await fetch('/api/instagram/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: input.value, accountId: idInput instanceof HTMLInputElement ? idInput.value : '' }),
    });
    if (!res.ok) throw new Error(await errorText(res));
    /** @type {unknown} */
    const body = await res.json();
    const username = typeof body === 'object' && body !== null && 'username' in body && typeof body.username === 'string' ? body.username : '';
    input.value = '';
    notice = { text: `Instagram @${username} connected. Pulling the last 30 days now, which takes a minute.`, warn: false };
    location.hash = '#/';
    await load();
  } catch (err) {
    notice = { text: err instanceof Error ? err.message : String(err), warn: true };
    render();
  } finally {
    if (button) button.disabled = false;
  }
}

async function syncNow() {
  syncing = true;
  render();
  try {
    const res = await fetch('/api/sync', { method: 'POST' });
    if (!res.ok) throw new Error(await errorText(res));
    /** @type {unknown} */
    const r = await res.json();
    const failed = typeof r === 'object' && r !== null && 'failed' in r && typeof r.failed === 'number' ? r.failed : 0;
    notice = failed ? { text: `${failed} channel(s) failed to sync. See the error on the channel.`, warn: true } : null;
  } catch (err) {
    notice = { text: err instanceof Error ? err.message : String(err), warn: true };
  }
  syncing = false;
  await load();
}

/** @param {'channels' | 'instagram' | 'facebook' | 'tiktok'} kind @param {string} id */
async function markSeen(kind, id) {
  await fetch(`/api/${kind}/${encodeURIComponent(id)}/alerts/seen`, { method: 'POST' });
  await load();
}

/** @param {'channels' | 'instagram' | 'facebook' | 'tiktok'} kind @param {string} id @param {string} label */
async function removeAccount(kind, id, label) {
  if (!confirm(`Stop tracking “${label}”? Its stored history will be deleted.`)) return;
  await fetch(`/api/${kind}/${encodeURIComponent(id)}`, { method: 'DELETE' });
  location.hash = '';
  await load();
}

// ---------- metrics ----------

/** Last 28 finalized days vs the 28 before them. @param {Daily[]} daily @param {string} finalThrough */
function windows(daily, finalThrough) {
  const final = daily.filter((d) => d.day <= finalThrough);
  return { cur: final.slice(-28), prev: final.slice(-56, -28) };
}

/** @param {Daily[]} rows */
function totals(rows) {
  const views = sum(rows, (r) => r.views);
  return {
    views,
    watchHours: sum(rows, (r) => r.minutes_watched) / 60,
    netSubs: sum(rows, (r) => r.subs_gained - r.subs_lost),
    avgDuration: views ? sum(rows, (r) => r.avg_view_duration * r.views) / views : 0,
  };
}

/** @param {number} cur @param {number} prev @param {boolean} comparable */
function pctDelta(cur, prev, comparable) {
  if (!comparable || prev <= 0) return null;
  const pct = ((cur - prev) / prev) * 100;
  return { text: `${pct >= 0 ? '▲' : '▼'} ${Math.abs(pct).toFixed(1)}% vs prior 28d`, dir: pct >= 0 ? 'up' : 'down' };
}

/** Audience change over ~7 days from daily snapshots. @param {{ day: string, count: number | null }[]} snaps */
function change7d(snaps) {
  const last = snaps.at(-1);
  if (!last || last.count === null) return null;
  const cutoff = new Date(`${last.day}T00:00:00`);
  cutoff.setDate(cutoff.getDate() - 7);
  const cutoffDay = cutoff.toLocaleDateString('en-CA');
  const older = [...snaps].reverse().find((sn) => sn.day <= cutoffDay && sn.count !== null);
  if (!older || older.count === null) return null;
  const diff = last.count - older.count;
  return { text: `${signed(diff)} in 7 days`, dir: diff >= 0 ? 'up' : 'down' };
}

// ---------- components ----------

/** @param {string} label @param {string} value @param {{ text: string, dir: string } | null} [delta] @param {string} [hint] */
function stat(label, value, delta, hint) {
  return h('div', { class: 'stat' },
    h('div', { class: 'label' }, label),
    h('div', { class: 'value num' }, value),
    delta ? h('div', { class: `delta num ${delta.dir}` }, delta.text) : h('div', { class: 'delta' }, hint ?? ' '),
  );
}

/** @param {string | null} src */
function avatar(src) {
  return src ? h('img', { src, alt: '', referrerpolicy: 'no-referrer' }) : h('div', { class: 'avatar-fallback' });
}

function header() {
  const accounts = [...(data?.channels ?? []), ...(data?.instagram ?? []), ...(data?.facebook ?? []), ...(data?.tiktok ?? [])];
  const lastSync = accounts.map((c) => c.last_synced_at).filter((x) => x !== null).sort().at(-1);
  return h('header', { class: 'topbar' },
    h('div', { class: 'wrap' },
      h('a', { class: 'brand', href: '#/' }, h('img', { src: '/icon.svg', alt: '' }), 'Channel Manager'),
      h('div', { class: 'spacer' }),
      lastSync ? h('span', { class: 'synced' }, `Synced ${ago(lastSync)}`) : null,
      accounts.length
        ? h('button', { class: 'btn', onclick: syncNow, disabled: syncing }, syncing ? 'Syncing…' : 'Sync now')
        : null,
      h('a', { class: 'btn primary', href: '#/add' }, '+ ', h('span', { class: 'label-long' }, 'Add account')),
    ),
  );
}

/** Connect page: YouTube via Google sign-in, Instagram via a pasted Meta dashboard token. */
function addAccount() {
  return h('div', { class: 'add' },
    h('h1', {}, 'Add an account'),
    h('section', { class: 'panel' },
      h('div', { class: 'panel-head' }, h('span', { class: 'platform yt' }, 'YouTube'), h('h2', {}, 'Connect a channel')),
      h('div', { class: 'panel-body stack' },
        h('p', {}, 'Sign in with the Google account that owns the channel. Read-only: views, watch time, subscribers and video stats.'),
        h('div', {}, h('a', { class: 'btn primary', href: '/auth/google' }, 'Connect with Google')),
      ),
    ),
    h('section', { class: 'panel' },
      h('div', { class: 'panel-head' }, h('span', { class: 'platform ig' }, 'Instagram'), h('h2', {}, 'Connect a professional account')),
      h('form', { class: 'panel-body stack', onsubmit: (e) => { if (e instanceof SubmitEvent) void connectInstagram(e); } },
        h('p', {}, 'Needs a Business or Creator account. In your Meta app, open Use cases → Instagram API → API setup with Unified login → 2. Generate access tokens, click Generate token next to your account, and paste it here. See docs/SETUP.md.'),
        h('label', { class: 'field' },
          h('span', {}, 'Access token'),
          h('input', { name: 'token', type: 'password', autocomplete: 'off', spellcheck: 'false', required: true, placeholder: 'IGAA… or EAA…' }),
        ),
        h('label', { class: 'field' },
          h('span', {}, 'Instagram account ID (needed for tokens starting with EAA)'),
          h('input', { name: 'accountId', inputmode: 'numeric', autocomplete: 'off', spellcheck: 'false', placeholder: 'The number under your username on the Meta token page' }),
        ),
        h('div', {}, h('button', { class: 'btn primary', type: 'submit' }, 'Connect Instagram')),
        h('p', { class: 'muted small' }, 'The token stays on this PC (data/channels.db) and is refreshed automatically before it expires.'),
      ),
    ),
    h('section', { class: 'panel' },
      h('div', { class: 'panel-head' }, h('span', { class: 'platform fb' }, 'Facebook'), h('h2', {}, 'Connect your Pages')),
      h('form', { class: 'panel-body stack', onsubmit: (e) => { if (e instanceof SubmitEvent) void connectFacebook(e); } },
        h('p', {}, 'Pages only (personal profiles have no analytics API). In Graph API Explorer, pick your Meta app, request pages_show_list, pages_read_engagement, read_insights (plus instagram_basic and instagram_manage_insights for linked Instagram), generate a user token, extend it to long-lived, and paste it here. See docs/SETUP.md.'),
        h('label', { class: 'field' },
          h('span', {}, 'Long-lived user access token'),
          h('input', { name: 'fbToken', type: 'password', autocomplete: 'off', spellcheck: 'false', required: true, placeholder: 'EAA…' }),
        ),
        h('label', { class: 'field' },
          h('span', {}, 'Page ID (optional; only if the app says no Pages were found)'),
          h('input', { name: 'pageId', inputmode: 'numeric', autocomplete: 'off', spellcheck: 'false', placeholder: 'Your Page → About → Page transparency → Page ID' }),
        ),
        h('div', {}, h('button', { class: 'btn primary', type: 'submit' }, 'Connect Facebook')),
        h('p', { class: 'muted small' }, 'Every Page the token manages is added. Their Page tokens are stored on this PC and do not expire.'),
      ),
    ),
    h('section', { class: 'panel' },
      h('div', { class: 'panel-head' }, h('span', { class: 'platform tt' }, 'TikTok'), h('h2', {}, 'Connect an account')),
      h('div', { class: 'panel-body stack' },
        data?.tiktok_enabled
          ? h('p', {}, 'Sign in with TikTok. Read-only: profile stats and your public videos. TikTok has no daily insights, so daily views and follower changes are worked out from daily snapshots and start the day after you connect.')
          : h('p', {}, 'Not set up yet: add TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET from your TikTok developer app to .env and restart. See docs/SETUP.md.'),
        h('div', {}, data?.tiktok_enabled ? h('a', { class: 'btn primary', href: '/auth/tiktok' }, 'Connect with TikTok') : h('button', { class: 'btn', disabled: true }, 'Connect with TikTok')),
      ),
    ),
  );
}

function emptyState() {
  return h('section', { class: 'empty' },
    h('img', { src: '/icon.svg', alt: '', width: 48, height: 48 }),
    h('h1', {}, 'Connect your first account'),
    h('p', {}, 'Track YouTube channels and Instagram professional accounts in one place. Access is read-only.'),
    h('a', { class: 'btn primary', href: '#/add' }, 'Add an account'),
  );
}

/** @param {Channel} c @param {string} finalThrough */
function channelCard(c, finalThrough) {
  const { cur, prev } = windows(c.daily, finalThrough);
  const t = totals(cur);
  const unseen = c.alerts.filter((a) => !a.seen).length;
  return h('a', { class: 'card', href: `#/c/${encodeURIComponent(c.id)}` },
    h('div', { class: 'chan' }, avatar(c.thumbnail),
      h('div', {}, h('div', { class: 'name' }, c.title), h('div', { class: 'handle' }, h('span', { class: 'platform yt' }, 'YouTube'), ' ', c.handle ?? '')),
      h('div', { class: 'spacer' }),
      c.last_error ? h('span', { class: 'badge error' }, 'Sync error') : null,
      unseen ? h('span', { class: 'badge alert' }, `${unseen} alert${unseen > 1 ? 's' : ''}`) : null,
    ),
    h('div', { class: 'card-stats' },
      stat('Subscribers', c.subscribers === null ? 'Hidden' : compact(c.subscribers), change7d(c.snapshots.map((s) => ({ day: s.day, count: s.subscribers })))),
      stat('Views · 28d', compact(t.views), pctDelta(t.views, totals(prev).views, prev.length === 28)),
      sparkline(cur.map((d) => d.views)),
    ),
  );
}

/** @param {Dashboard} d */
function overview(d) {
  return h('div', { class: 'grid' },
    ...d.channels.map((c) => channelCard(c, d.final_through)),
    ...d.instagram.map((a) => igCard(a, d.ig_final_through)),
    ...d.facebook.map((p) => fbCard(p, d.fb_final_through)),
    ...d.tiktok.map(ttCard),
  );
}

const accountCount = () => (data?.channels.length ?? 0) + (data?.instagram.length ?? 0) + (data?.facebook.length ?? 0) + (data?.tiktok.length ?? 0);

/** @param {Channel} c @param {string} finalThrough */
function detail(c, finalThrough) {
  const { cur, prev } = windows(c.daily, finalThrough);
  const t = totals(cur);
  const p = totals(prev);
  const comparable = prev.length === 28;
  const unseen = c.alerts.filter((a) => !a.seen).length;
  const many = accountCount() > 1;
  const waiting = !c.last_synced_at && !c.last_error;

  return h('div', { class: 'detail' },
    h('div', { class: 'detail-head' },
      h('div', { class: 'chan' }, avatar(c.thumbnail),
        h('div', {},
          h('h1', {}, c.title),
          h('div', { class: 'handle' },
            [c.handle, c.last_synced_at ? `synced ${ago(c.last_synced_at)}` : 'first sync running…'].filter(Boolean).join(' · ')),
        ),
      ),
      h('div', { class: 'spacer' }),
      many ? h('a', { class: 'btn quiet', href: '#/' }, 'All accounts') : null,
      h('button', { class: 'btn quiet danger', onclick: () => removeAccount('channels', c.id, c.title) }, 'Remove'),
    ),
    c.last_error ? h('div', { class: 'notice warn' }, `Last sync failed: ${c.last_error}`) : null,
    waiting ? h('div', { class: 'notice' }, 'Pulling your channel history from YouTube. This usually takes a few seconds.') : null,

    h('div', { class: 'kpis' },
      stat('Subscribers', c.subscribers === null ? 'Hidden' : fmt(c.subscribers), change7d(c.snapshots.map((s) => ({ day: s.day, count: s.subscribers })))),
      stat('Views · 28d', fmt(t.views), pctDelta(t.views, p.views, comparable)),
      stat('Watch time · 28d', `${fmt(Math.round(t.watchHours))} h`, pctDelta(t.watchHours, p.watchHours, comparable)),
      stat('Net subscribers · 28d', signed(t.netSubs), comparable ? { text: `${signed(p.netSubs)} prior 28d`, dir: t.netSubs >= p.netSubs ? 'up' : 'down' } : null),
      stat('Avg view duration', duration(t.avgDuration), pctDelta(t.avgDuration, p.avgDuration, comparable)),
      stat('Lifetime views', compact(c.total_views ?? 0), null, `${fmt(c.video_count)} videos`),
    ),

    h('section', { class: 'panel' },
      h('div', { class: 'panel-head' }, h('h2', {}, 'Alerts'), h('span', { class: 'hint' }, 'Unusual days vs your 28-day baseline'),
        h('div', { class: 'spacer' }),
        unseen ? h('button', { class: 'btn quiet', onclick: () => markSeen('channels', c.id) }, 'Mark all read') : null),
      c.alerts.length
        ? h('ul', { class: 'alerts' }, ...c.alerts.slice(0, 10).map(alertItem))
        : h('div', { class: 'panel-body muted' }, 'No alerts. Spikes, drops and subscriber losses show up here.'),
    ),

    h('div', { class: 'two-col' },
      h('section', { class: 'panel' },
        h('div', { class: 'panel-head' }, h('h2', {}, 'Views per day'), h('span', { class: 'hint' }, 'Last 90 days')),
        h('div', { class: 'panel-body' }, lineChart(ytViews(c), ytFinal(c, finalThrough), 'Views per day, last 90 days', 'views'),
          h('p', { class: 'chart-note' }, 'Days run midnight to midnight Pacific time, as in YouTube Studio. Dashed: recent days, estimated from public view counts until YouTube finalizes them.')),
      ),
      h('section', { class: 'panel' },
        h('div', { class: 'panel-head' }, h('h2', {}, 'Subscribers gained & lost'),
          h('div', { class: 'spacer' }),
          h('div', { class: 'legend' }, h('span', {}, h('span', { class: 'sw pos' }), 'Gained'), h('span', {}, h('span', { class: 'sw neg' }), 'Lost'))),
        h('div', { class: 'panel-body' }, subsChart(c.daily)),
      ),
    ),
    dailyTable(c.daily),
    videosTable(c.videos),
  );
}

const ALERT_META = /** @type {const} */ ({
  views_spike: { icon: '▲', label: 'Spike' },
  views_drop: { icon: '▼', label: 'Drop' },
  subs_net_loss: { icon: '!', label: 'Audience loss' },
});

/** @param {AlertRow} a */
function alertItem(a) {
  const meta = a.kind === 'views_spike' || a.kind === 'views_drop' || a.kind === 'subs_net_loss'
    ? ALERT_META[a.kind]
    : { icon: '•', label: a.kind };
  return h('li', { class: a.seen ? '' : 'unseen' },
    h('span', { class: 'icon', 'aria-hidden': 'true' }, meta.icon),
    h('div', {}, h('div', { class: 'kind' }, meta.label), a.message),
  );
}

/** @param {Daily[]} daily */
function dailyTable(daily) {
  return h('section', { class: 'panel' },
    h('details', {},
      h('summary', {}, 'Daily data table'),
      h('div', { class: 'table-wrap' },
        h('table', {},
          h('thead', {}, h('tr', {}, ...['Day', 'Views', 'Watch min', 'Avg duration', 'Subs +', 'Subs −', 'Likes', 'Comments', 'Shares'].map((x) => h('th', {}, x)))),
          h('tbody', {}, ...[...daily].reverse().map((d) => h('tr', {},
            h('td', {}, d.day), h('td', {}, fmt(d.views)), h('td', {}, fmt(d.minutes_watched)), h('td', {}, duration(d.avg_view_duration)),
            h('td', {}, fmt(d.subs_gained)), h('td', {}, fmt(d.subs_lost)), h('td', {}, fmt(d.likes)), h('td', {}, fmt(d.comments)), h('td', {}, fmt(d.shares)),
          ))),
        ),
      ),
    ),
  );
}

/** @param {Video[]} videos */
function videosTable(videos) {
  return h('section', { class: 'panel' },
    h('div', { class: 'panel-head' }, h('h2', {}, 'Recent uploads'), h('span', { class: 'hint' }, 'Gained = views added over the last 7 days of tracking')),
    videos.length
      ? h('div', { class: 'table-wrap' },
        h('table', {},
          h('thead', {}, h('tr', {}, ...['Video', 'Published', 'Views', 'Gained', 'Likes', 'Comments'].map((x) => h('th', {}, x)))),
          h('tbody', {}, ...videos.map((v) => {
            const tracking = v.tracked_since === v.snapshot_day;
            return h('tr', {},
              h('td', {}, h('div', { class: 'video' },
                v.thumbnail ? h('img', { src: v.thumbnail, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }) : null,
                h('a', { href: `https://www.youtube.com/watch?v=${encodeURIComponent(v.id)}`, target: '_blank', rel: 'noopener' }, v.title))),
              h('td', {}, longDate(v.published_at)),
              h('td', {}, fmt(v.views)),
              h('td', { title: tracking ? 'Tracking started today' : `Since ${v.tracked_since > dayMinus(v.snapshot_day, 7) ? v.tracked_since : dayMinus(v.snapshot_day, 7)}` },
                tracking ? h('span', { class: 'muted' }, 'new') : signed(v.views_gained)),
              h('td', {}, fmt(v.likes)),
              h('td', {}, fmt(v.comments)),
            );
          })),
        ))
      : h('div', { class: 'panel-body muted' }, 'No uploads found yet.'),
  );
}

/** @param {string} day @param {number} n */
function dayMinus(day, n) {
  const d = new Date(`${day}T00:00:00`);
  d.setDate(d.getDate() - n);
  return d.toLocaleDateString('en-CA');
}

// ---------- Instagram ----------

/** @typedef {Exclude<keyof IgDaily, 'day'>} IgMetric */

/** @param {IgDaily[]} daily @param {string} finalThrough */
function igWindows(daily, finalThrough) {
  const final = daily.filter((d) => d.day <= finalThrough);
  return { cur: final.slice(-28), prev: final.slice(-56, -28) };
}

/** @param {IgDaily[]} rows @param {IgMetric} key */
const igSum = (rows, key) => rows.reduce((a, r) => a + (r[key] ?? 0), 0);

/** Views when Meta provides it for the account, otherwise reach. @param {IgDaily[]} daily @returns {IgMetric} */
const primaryMetric = (daily) => (daily.some((d) => d.views !== null) ? 'views' : 'reach');

/** @param {IgAccount} a */
const followers7d = (a) => change7d(a.snapshots.map((s) => ({ day: s.day, count: s.followers })));

/** @param {IgAccount} a @param {string} finalThrough */
function igCard(a, finalThrough) {
  const { cur, prev } = igWindows(a.daily, finalThrough);
  const k = primaryMetric(a.daily);
  const unseen = a.alerts.filter((x) => !x.seen).length;
  return h('a', { class: 'card', href: `#/ig/${encodeURIComponent(a.id)}` },
    h('div', { class: 'chan' }, avatar(a.picture),
      h('div', {}, h('div', { class: 'name' }, a.name || `@${a.username}`),
        h('div', { class: 'handle' }, h('span', { class: 'platform ig' }, 'Instagram'), ` @${a.username}`)),
      h('div', { class: 'spacer' }),
      a.last_error ? h('span', { class: 'badge error' }, a.last_synced_at ? 'Partial sync' : 'Sync error') : null,
      unseen ? h('span', { class: 'badge alert' }, `${unseen} alert${unseen > 1 ? 's' : ''}`) : null,
    ),
    h('div', { class: 'card-stats' },
      stat('Followers', a.followers === null ? '—' : compact(a.followers), followers7d(a)),
      stat(`${k === 'views' ? 'Views' : 'Reach'} · 28d`, compact(igSum(cur, k)), pctDelta(igSum(cur, k), igSum(prev, k), prev.length === 28)),
      sparkline(known(cur, k).map((d) => d.value)),
    ),
  );
}

/** @param {AlertRow[]} alerts @param {() => void} onSeen */
function alertsPanel(alerts, onSeen) {
  const unseen = alerts.filter((a) => !a.seen).length;
  return h('section', { class: 'panel' },
    h('div', { class: 'panel-head' }, h('h2', {}, 'Alerts'), h('span', { class: 'hint' }, 'Unusual days vs your 28-day baseline'),
      h('div', { class: 'spacer' }),
      unseen ? h('button', { class: 'btn quiet', onclick: onSeen }, 'Mark all read') : null),
    alerts.length
      ? h('ul', { class: 'alerts' }, ...alerts.slice(0, 10).map(alertItem))
      : h('div', { class: 'panel-body muted' }, 'No alerts. Spikes, drops and follower losses show up here.'),
  );
}

/** @param {IgAccount} a @param {string} finalThrough */
function igDetail(a, finalThrough) {
  const { cur, prev } = igWindows(a.daily, finalThrough);
  const comparable = prev.length === 28;
  const k = primaryMetric(a.daily);
  const kLabel = k === 'views' ? 'Views' : 'Reach';
  const waiting = !a.last_synced_at && !a.last_error;
  /** @param {string} label @param {IgMetric} key */
  const kpi = (label, key) => stat(`${label} · 28d`, cur.some((d) => d[key] !== null) ? fmt(igSum(cur, key)) : '—',
    pctDelta(igSum(cur, key), igSum(prev, key), comparable));

  return h('div', { class: 'detail' },
    h('div', { class: 'detail-head' },
      h('div', { class: 'chan' }, avatar(a.picture),
        h('div', {},
          h('h1', {}, a.name || `@${a.username}`),
          h('div', { class: 'handle' }, h('span', { class: 'platform ig' }, 'Instagram'),
            ` ${[`@${a.username}`, a.account_type === 'MEDIA_CREATOR' || a.account_type === 'Media_Creator' ? 'Creator' : a.account_type ? 'Business' : null,
              a.last_synced_at ? `synced ${ago(a.last_synced_at)}` : 'first sync running…'].filter(Boolean).join(' · ')}`),
        ),
      ),
      h('div', { class: 'spacer' }),
      accountCount() > 1 ? h('a', { class: 'btn quiet', href: '#/' }, 'All accounts') : null,
      h('button', { class: 'btn quiet danger', onclick: () => removeAccount('instagram', a.id, `@${a.username}`) }, 'Remove'),
    ),
    a.last_error ? h('div', { class: 'notice warn' }, a.last_synced_at ? a.last_error : `Last sync failed: ${a.last_error}`) : null,
    waiting ? h('div', { class: 'notice' }, 'Pulling the last 30 days from Instagram. This takes about a minute.') : null,

    h('div', { class: 'kpis' },
      stat('Followers', fmt(a.followers), followers7d(a), `${fmt(a.media_count)} posts`),
      kpi('Views', 'views'),
      kpi('Reach', 'reach'),
      kpi('Accounts engaged', 'accounts_engaged'),
      kpi('Interactions', 'total_interactions'),
      kpi('Profile link taps', 'profile_links_taps'),
    ),

    alertsPanel(a.alerts, () => { void markSeen('instagram', a.id); }),

    h('div', { class: 'two-col' },
      h('section', { class: 'panel' },
        h('div', { class: 'panel-head' }, h('h2', {}, `${kLabel} per day`), h('span', { class: 'hint' }, 'Last 30 days, growing to 90')),
        h('div', { class: 'panel-body' }, lineChart(known(a.daily, k), finalThrough, `${kLabel} per day`, k),
          h('p', { class: 'chart-note' }, 'Dashed: the last few days, which Instagram is still finalizing (up to 48h).')),
      ),
      h('section', { class: 'panel' },
        h('div', { class: 'panel-head' }, h('h2', {}, 'Followers'), h('span', { class: 'hint' }, 'One point per daily sync')),
        h('div', { class: 'panel-body' },
          a.snapshots.length >= 2
            ? lineChart(a.snapshots.map((s) => ({ day: s.day, value: s.followers })), null, 'Followers over time', 'followers', false)
            : h('p', { class: 'muted' }, 'Instagram does not share follower history, so this chart builds up from the day you connected.')),
      ),
    ),
    igDailyTable(a.daily),
    igMediaTable(a.media),
  );
}

/** @param {IgDaily[]} daily */
function igDailyTable(daily) {
  /** @type {[string, IgMetric][]} */
  const cols = [['Views', 'views'], ['Reach', 'reach'], ['Engaged', 'accounts_engaged'], ['Interactions', 'total_interactions'],
    ['Likes', 'likes'], ['Comments', 'comments'], ['Shares', 'shares'], ['Saves', 'saves'], ['Link taps', 'profile_links_taps']];
  return h('section', { class: 'panel' },
    h('details', {},
      h('summary', {}, 'Daily data table'),
      h('div', { class: 'table-wrap' },
        h('table', {},
          h('thead', {}, h('tr', {}, h('th', {}, 'Day'), ...cols.map(([label]) => h('th', {}, label)))),
          h('tbody', {}, ...[...daily].reverse().map((d) => h('tr', {}, h('td', {}, d.day), ...cols.map(([, key]) => h('td', {}, fmt(d[key])))))),
        ),
      ),
    ),
  );
}

/** @param {IgMedia} m */
function mediaKind(m) {
  if (m.product_type === 'REELS') return 'Reel';
  if (m.product_type === 'STORY') return 'Story';
  return m.media_type === 'CAROUSEL_ALBUM' ? 'Carousel' : m.media_type === 'VIDEO' ? 'Video' : 'Photo';
}

/** Days Instagram answered for. A missing day is a gap, not zero. @param {IgDaily[]} daily @param {IgMetric} k @returns {{ day: string, value: number }[]} */
const known = (daily, k) => daily.flatMap((d) => { const value = d[k]; return value === null ? [] : [{ day: d.day, value }]; });

/** @param {IgMedia[]} media */
function igMediaTable(media) {
  return h('section', { class: 'panel' },
    h('div', { class: 'panel-head' }, h('h2', {}, 'Recent posts'), h('span', { class: 'hint' }, 'Latest 25, lifetime totals')),
    media.length
      ? h('div', { class: 'table-wrap' },
        h('table', {},
          h('thead', {}, h('tr', {}, ...['Post', 'Type', 'Posted', 'Views', 'Reach', 'Likes', 'Comments', 'Saves', 'Shares'].map((x) => h('th', {}, x)))),
          h('tbody', {}, ...media.map((m) => {
            const caption = (m.caption ?? '').replace(/\s+/g, ' ').trim();
            const text = caption ? (caption.length > 80 ? `${caption.slice(0, 80)}…` : caption) : '(no caption)';
            return h('tr', {},
              h('td', {}, h('div', { class: 'video' },
                m.thumbnail ? h('img', { src: m.thumbnail, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', class: 'square' }) : null,
                m.permalink ? h('a', { href: m.permalink, target: '_blank', rel: 'noopener' }, text) : h('span', {}, text))),
              h('td', {}, mediaKind(m)),
              h('td', {}, longDate(m.posted_at)),
              h('td', {}, fmt(m.views)), h('td', {}, fmt(m.reach)), h('td', {}, fmt(m.likes)),
              h('td', {}, fmt(m.comments)), h('td', {}, fmt(m.saves)), h('td', {}, fmt(m.shares)),
            );
          })),
        ))
      : h('div', { class: 'panel-body muted' }, 'No posts found yet.'),
  );
}

// ---------- Facebook ----------

/** @type {Record<string, string>} */
const FB_LABELS = {
  page_media_view: 'Views', page_total_media_view_unique: 'Viewers', page_post_engagements: 'Engagements',
  page_daily_follows_unique: 'New follows', page_daily_unfollows_unique: 'Unfollows', page_views_total: 'Page visits', page_video_views: 'Video views',
};
/** @param {string} m */
const fbLabel = (m) => FB_LABELS[m] ?? m.replace(/^page_/, '').replace(/_/g, ' ');
/** @param {FbDaily} d @param {string} m */
const fbVal = (d, m) => { const v = d[m]; return typeof v === 'number' ? v : 0; };
/** @param {FbDaily[]} rows @param {string} m */
const fbSum = (rows, m) => rows.reduce((a, r) => a + fbVal(r, m), 0);
/** Views when available, else engagements. @param {FbPage} p */
const fbPrimary = (p) => (p.metrics.includes('page_media_view') ? 'page_media_view'
  : p.metrics.includes('page_post_engagements') ? 'page_post_engagements' : p.metrics[0] ?? 'page_media_view');
/** @param {FbDaily[]} daily @param {string} finalThrough */
function fbWindows(daily, finalThrough) {
  const final = daily.filter((d) => d.day <= finalThrough);
  return { cur: final.slice(-28), prev: final.slice(-56, -28) };
}
/** @param {FbPage} p */
const fbFollowers7d = (p) => change7d(p.snapshots.map((s) => ({ day: s.day, count: s.followers })));

/** @param {FbPage} p @param {string} finalThrough */
function fbCard(p, finalThrough) {
  const { cur, prev } = fbWindows(p.daily, finalThrough);
  const k = fbPrimary(p);
  const unseen = p.alerts.filter((x) => !x.seen).length;
  return h('a', { class: 'card', href: `#/fb/${encodeURIComponent(p.id)}` },
    h('div', { class: 'chan' }, avatar(p.picture),
      h('div', {}, h('div', { class: 'name' }, p.name), h('div', { class: 'handle' }, h('span', { class: 'platform fb' }, 'Facebook'), ` ${p.category ?? 'Page'}`)),
      h('div', { class: 'spacer' }),
      p.last_error ? h('span', { class: 'badge error' }, p.last_synced_at ? 'Partial sync' : 'Sync error') : null,
      unseen ? h('span', { class: 'badge alert' }, `${unseen} alert${unseen > 1 ? 's' : ''}`) : null,
    ),
    h('div', { class: 'card-stats' },
      stat('Followers', p.followers === null ? '—' : compact(p.followers), fbFollowers7d(p)),
      stat(`${fbLabel(k)} · 28d`, p.metrics.includes(k) ? compact(fbSum(cur, k)) : '—', pctDelta(fbSum(cur, k), fbSum(prev, k), prev.length === 28)),
      sparkline(cur.map((d) => fbVal(d, k))),
    ),
  );
}

/** @param {FbPage} p @param {string} finalThrough */
function fbDetail(p, finalThrough) {
  const { cur, prev } = fbWindows(p.daily, finalThrough);
  const comparable = prev.length === 28;
  const k = fbPrimary(p);
  const waiting = !p.last_synced_at && !p.last_error;
  const kpiMetrics = Object.keys(FB_LABELS).filter((m) => p.metrics.includes(m)).slice(0, 5);

  return h('div', { class: 'detail' },
    h('div', { class: 'detail-head' },
      h('div', { class: 'chan' }, avatar(p.picture),
        h('div', {},
          h('h1', {}, p.name),
          h('div', { class: 'handle' }, h('span', { class: 'platform fb' }, 'Facebook'),
            ` ${[p.category, p.ig_account_id ? 'Instagram linked' : null, p.last_synced_at ? `synced ${ago(p.last_synced_at)}` : 'first sync running…'].filter(Boolean).join(' · ')}`),
        ),
      ),
      h('div', { class: 'spacer' }),
      accountCount() > 1 ? h('a', { class: 'btn quiet', href: '#/' }, 'All accounts') : null,
      h('button', { class: 'btn quiet danger', onclick: () => removeAccount('facebook', p.id, p.name) }, 'Remove'),
    ),
    p.last_error ? h('div', { class: 'notice warn' }, p.last_synced_at ? p.last_error : `Last sync failed: ${p.last_error}`) : null,
    waiting ? h('div', { class: 'notice' }, 'Pulling the last 30 days from Facebook. This takes a few seconds.') : null,

    h('div', { class: 'kpis' },
      stat('Followers', fmt(p.followers), fbFollowers7d(p), p.fans !== null ? `${fmt(p.fans)} likes` : undefined),
      ...kpiMetrics.map((m) => stat(`${fbLabel(m)} · 28d`, fmt(fbSum(cur, m)), pctDelta(fbSum(cur, m), fbSum(prev, m), comparable))),
    ),

    alertsPanel(p.alerts, () => { void markSeen('facebook', p.id); }),

    h('div', { class: 'two-col' },
      h('section', { class: 'panel' },
        h('div', { class: 'panel-head' }, h('h2', {}, `${fbLabel(k)} per day`), h('span', { class: 'hint' }, 'Last 30 days, growing to 90')),
        h('div', { class: 'panel-body' },
          p.metrics.includes(k)
            ? lineChart(p.daily.map((d) => ({ day: d.day, value: fbVal(d, k) })), finalThrough, `${fbLabel(k)} per day`, fbLabel(k).toLowerCase())
            : h('p', { class: 'muted' }, 'No Page insights yet. See the note above if Meta refused them.'),
          h('p', { class: 'chart-note' }, 'Dashed: the last few days, which Facebook is still finalizing.')),
      ),
      h('section', { class: 'panel' },
        h('div', { class: 'panel-head' }, h('h2', {}, 'Followers'), h('span', { class: 'hint' }, 'One point per daily sync')),
        h('div', { class: 'panel-body' },
          p.snapshots.length >= 2
            ? lineChart(p.snapshots.map((s) => ({ day: s.day, value: s.followers })), null, 'Followers over time', 'followers', false)
            : h('p', { class: 'muted' }, 'Follower history builds up from the day you connected.')),
      ),
    ),
    fbDailyTable(p),
    fbPostsTable(p.posts),
  );
}

/** @param {FbPage} p */
function fbDailyTable(p) {
  const cols = [...Object.keys(FB_LABELS).filter((m) => p.metrics.includes(m)), ...p.metrics.filter((m) => !(m in FB_LABELS))];
  return h('section', { class: 'panel' },
    h('details', {},
      h('summary', {}, 'Daily data table'),
      h('div', { class: 'table-wrap' },
        h('table', {},
          h('thead', {}, h('tr', {}, h('th', {}, 'Day'), ...cols.map((m) => h('th', {}, fbLabel(m))))),
          h('tbody', {}, ...[...p.daily].reverse().map((d) => h('tr', {}, h('td', {}, d.day), ...cols.map((m) => h('td', {}, typeof d[m] === 'number' ? fmt(fbVal(d, m)) : '—'))))),
        ),
      ),
    ),
  );
}

/** @param {FbPost[]} posts */
function fbPostsTable(posts) {
  return h('section', { class: 'panel' },
    h('div', { class: 'panel-head' }, h('h2', {}, 'Recent posts'), h('span', { class: 'hint' }, 'Latest 25, current totals')),
    posts.length
      ? h('div', { class: 'table-wrap' },
        h('table', {},
          h('thead', {}, h('tr', {}, ...['Post', 'Posted', 'Reactions', 'Comments', 'Shares'].map((x) => h('th', {}, x)))),
          h('tbody', {}, ...posts.map((m) => {
            const text0 = (m.message ?? '').replace(/\s+/g, ' ').trim();
            const text = text0 ? (text0.length > 80 ? `${text0.slice(0, 80)}…` : text0) : '(no text)';
            return h('tr', {},
              h('td', {}, h('div', { class: 'video' },
                m.picture ? h('img', { src: m.picture, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', class: 'square' }) : null,
                m.permalink ? h('a', { href: m.permalink, target: '_blank', rel: 'noopener' }, text) : h('span', {}, text))),
              h('td', {}, longDate(m.created_at)),
              h('td', {}, fmt(m.reactions)), h('td', {}, fmt(m.comments)), h('td', {}, fmt(m.shares)),
            );
          })),
        ))
      : h('div', { class: 'panel-body muted' }, 'No posts found yet.'),
  );
}

// ---------- TikTok ----------

/** @param {TtAccount} a */
const ttFollowers7d = (a) => change7d(a.snapshots.map((s) => ({ day: s.day, count: s.followers })));
/** Last 28 days of derived view gains (TikTok data is final as soon as it is counted). @param {TtAccount} a */
const ttWindows = (a) => ({ cur: a.daily.slice(-28), prev: a.daily.slice(-56, -28) });

/** @param {TtAccount} a */
function ttCard(a) {
  const { cur, prev } = ttWindows(a);
  const unseen = a.alerts.filter((x) => !x.seen).length;
  return h('a', { class: 'card', href: `#/tt/${encodeURIComponent(a.id)}` },
    h('div', { class: 'chan' }, avatar(a.avatar),
      h('div', {}, h('div', { class: 'name' }, a.display_name),
        h('div', { class: 'handle' }, h('span', { class: 'platform tt' }, 'TikTok'), a.username ? ` @${a.username}` : '')),
      h('div', { class: 'spacer' }),
      a.last_error ? h('span', { class: 'badge error' }, 'Sync error') : null,
      unseen ? h('span', { class: 'badge alert' }, `${unseen} alert${unseen > 1 ? 's' : ''}`) : null,
    ),
    h('div', { class: 'card-stats' },
      stat('Followers', a.followers === null ? '—' : compact(a.followers), ttFollowers7d(a)),
      stat('Views gained · 28d', cur.length ? compact(sum(cur, (d) => d.views)) : '—', pctDelta(sum(cur, (d) => d.views), sum(prev, (d) => d.views), prev.length === 28)),
      sparkline(cur.map((d) => d.views)),
    ),
  );
}

/** @param {TtAccount} a */
function ttDetail(a) {
  const { cur, prev } = ttWindows(a);
  const comparable = prev.length === 28;
  const waiting = !a.last_synced_at && !a.last_error;
  const totalViews = sum(a.videos, (v) => v.views);

  return h('div', { class: 'detail' },
    h('div', { class: 'detail-head' },
      h('div', { class: 'chan' }, avatar(a.avatar),
        h('div', {},
          h('h1', {}, a.display_name),
          h('div', { class: 'handle' }, h('span', { class: 'platform tt' }, 'TikTok'),
            ` ${[a.username ? `@${a.username}` : null, a.last_synced_at ? `synced ${ago(a.last_synced_at)}` : 'first sync running…'].filter(Boolean).join(' · ')}`),
        ),
      ),
      h('div', { class: 'spacer' }),
      accountCount() > 1 ? h('a', { class: 'btn quiet', href: '#/' }, 'All accounts') : null,
      h('button', { class: 'btn quiet danger', onclick: () => removeAccount('tiktok', a.id, a.display_name) }, 'Remove'),
    ),
    a.last_error ? h('div', { class: 'notice warn' }, `Last sync failed: ${a.last_error}`) : null,
    waiting ? h('div', { class: 'notice' }, 'Pulling your profile and videos from TikTok.') : null,
    a.daily.length === 0 && a.last_synced_at
      ? h('div', { class: 'notice' }, 'TikTok has no daily insights API. Daily views and follower changes are calculated from snapshots, so they appear after the second daily sync.')
      : null,

    h('div', { class: 'kpis' },
      stat('Followers', fmt(a.followers), ttFollowers7d(a), a.following !== null ? `${fmt(a.following)} following` : undefined),
      stat('Views gained · 28d', cur.length ? fmt(sum(cur, (d) => d.views)) : '—', pctDelta(sum(cur, (d) => d.views), sum(prev, (d) => d.views), comparable), 'from daily snapshots'),
      stat('Total likes', fmt(a.likes), null, 'across all videos'),
      stat('Videos', fmt(a.video_count), null, `${fmt(a.videos.length)} tracked`),
      stat('Views on tracked videos', compact(totalViews), null, 'lifetime'),
    ),

    alertsPanel(a.alerts, () => { void markSeen('tiktok', a.id); }),

    h('div', { class: 'two-col' },
      h('section', { class: 'panel' },
        h('div', { class: 'panel-head' }, h('h2', {}, 'Views gained per day'), h('span', { class: 'hint' }, 'Change in video view counters between daily syncs')),
        h('div', { class: 'panel-body' },
          a.daily.length
            ? lineChart(a.daily.map((d) => ({ day: d.day, value: d.views })), null, 'Views gained per day', 'views gained')
            : h('p', { class: 'muted' }, 'Appears after the second daily sync.')),
      ),
      h('section', { class: 'panel' },
        h('div', { class: 'panel-head' }, h('h2', {}, 'Followers'), h('span', { class: 'hint' }, 'One point per daily sync')),
        h('div', { class: 'panel-body' },
          a.snapshots.length >= 2
            ? lineChart(a.snapshots.map((s) => ({ day: s.day, value: s.followers })), null, 'Followers over time', 'followers', false)
            : h('p', { class: 'muted' }, 'Follower history builds up from the day you connected.')),
      ),
    ),
    ttVideosTable(a.videos),
  );
}

/** @param {TtVideo[]} videos */
function ttVideosTable(videos) {
  return h('section', { class: 'panel' },
    h('div', { class: 'panel-head' }, h('h2', {}, 'Recent videos'), h('span', { class: 'hint' }, 'Latest 40 public videos · Gained = views over the last 7 days of tracking')),
    videos.length
      ? h('div', { class: 'table-wrap' },
        h('table', {},
          h('thead', {}, h('tr', {}, ...['Video', 'Posted', 'Views', 'Gained', 'Likes', 'Comments', 'Shares'].map((x) => h('th', {}, x)))),
          h('tbody', {}, ...videos.map((v) => {
            const t0 = (v.title ?? '').replace(/\s+/g, ' ').trim();
            const text = t0 ? (t0.length > 80 ? `${t0.slice(0, 80)}…` : t0) : '(no caption)';
            const tracking = v.tracked_since === v.snapshot_day;
            return h('tr', {},
              h('td', {}, h('div', { class: 'video' },
                v.cover ? h('img', { src: v.cover, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', class: 'square' }) : null,
                v.share_url ? h('a', { href: v.share_url, target: '_blank', rel: 'noopener' }, text) : h('span', {}, text))),
              h('td', {}, longDate(v.created_at)),
              h('td', {}, fmt(v.views)),
              h('td', {}, tracking ? h('span', { class: 'muted' }, 'new') : signed(v.views_gained)),
              h('td', {}, fmt(v.likes)), h('td', {}, fmt(v.comments)), h('td', {}, fmt(v.shares)),
            );
          })),
        ))
      : h('div', { class: 'panel-body muted' }, 'No public videos found yet.'),
  );
}

// ---------- Workspace: one shape for every platform, sidebar, Analytics, Monitor, Calendar ----------

/** @typedef {'youtube' | 'instagram' | 'facebook' | 'tiktok'} Platform */
/** @typedef {{ day: string, value: number }} Point */
/** @typedef {{ title: string, url: string | null, thumb: string | null, at: string }} PostItem */
/** @typedef {{ key: string, platform: Platform, name: string, handle: string, avatar: string | null, href: string,
 *   audience: number | null, audienceLabel: string, audienceSeries: Point[], viewsLabel: string, views: Point[],
 *   finalThrough: string | null, likes: number | null, likesNote: string, posts: PostItem[],
 *   lastSynced: string | null, error: string | null, cls: string }} Unified */

// Fixed per platform (validated palette slots 1–4; identity never follows rank or filters).
const PLATFORM = /** @type {const} */ ({
  youtube: { label: 'YouTube', cls: 'yt', order: 0 },
  instagram: { label: 'Instagram', cls: 'ig', order: 1 },
  facebook: { label: 'Facebook', cls: 'fb', order: 2 },
  tiktok: { label: 'TikTok', cls: 'tt', order: 3 },
});

const today = () => new Date().toLocaleDateString('en-CA');
/** @param {string} iso */
const localDayOf = (iso) => new Date(iso).toLocaleDateString('en-CA');
/** @param {Point[]} points @param {number} n */
const lastDays = (points, n) => { const cutoff = dayMinus(today(), n); return points.filter((p) => p.day > cutoff); };
/** @param {Point[]} points */
const total = (points) => sum(points, (p) => p.value);

/** Analytics days, then live-count estimates for the days YouTube Analytics hasn't reported yet. @param {Channel} c */
const ytViews = (c) => [...c.daily.map((x) => ({ day: x.day, value: x.views })), ...(c.estimated ?? []).map((x) => ({ day: x.day, value: x.views }))];
/** Estimated days are always drawn dashed. @param {Channel} c @param {string} finalThrough */
const ytFinal = (c, finalThrough) => {
  const last = c.daily.at(-1)?.day;
  return c.estimated?.length && last && last < finalThrough ? last : finalThrough;
};

/** @param {Dashboard} d @returns {Unified[]} */
function unify(d) {
  /** @type {Unified[]} */
  const out = [];
  for (const c of d.channels) {
    const final = c.daily.filter((x) => x.day <= d.final_through);
    out.push({
      key: `yt:${c.id}`, platform: 'youtube', name: c.title, handle: c.handle ?? '', avatar: c.thumbnail, href: `#/c/${encodeURIComponent(c.id)}`,
      audience: c.subscribers, audienceLabel: 'Subscribers',
      audienceSeries: c.snapshots.flatMap((s) => (s.subscribers === null ? [] : [{ day: s.day, value: s.subscribers }])),
      viewsLabel: 'Views', views: ytViews(c), finalThrough: ytFinal(c, d.final_through),
      likes: sum(final.slice(-28), (x) => x.likes), likesNote: '28d',
      posts: c.videos.map((v) => ({ title: v.title, url: `https://www.youtube.com/watch?v=${encodeURIComponent(v.id)}`, thumb: v.thumbnail, at: v.published_at })),
      lastSynced: c.last_synced_at, error: c.last_error, cls: 'yt',
    });
  }
  for (const a of d.instagram) {
    const k = primaryMetric(a.daily);
    const { cur } = igWindows(a.daily, d.ig_final_through);
    out.push({
      key: `ig:${a.id}`, platform: 'instagram', name: a.name || `@${a.username}`, handle: `@${a.username}`, avatar: a.picture, href: `#/ig/${encodeURIComponent(a.id)}`,
      audience: a.followers, audienceLabel: 'Followers', audienceSeries: a.snapshots.map((s) => ({ day: s.day, value: s.followers })),
      viewsLabel: k === 'views' ? 'Views' : 'Reach', views: known(a.daily, k), finalThrough: d.ig_final_through,
      likes: cur.some((x) => x.likes !== null) ? igSum(cur, 'likes') : null, likesNote: '28d',
      posts: a.media.map((m) => ({ title: m.caption ?? '', url: m.permalink, thumb: m.thumbnail, at: m.posted_at })),
      lastSynced: a.last_synced_at, error: a.last_error, cls: 'ig',
    });
  }
  for (const p of d.facebook) {
    const k = fbPrimary(p);
    const { cur } = fbWindows(p.daily, d.fb_final_through);
    out.push({
      key: `fb:${p.id}`, platform: 'facebook', name: p.name, handle: p.category ?? 'Page', avatar: p.picture, href: `#/fb/${encodeURIComponent(p.id)}`,
      audience: p.followers, audienceLabel: 'Followers', audienceSeries: p.snapshots.map((s) => ({ day: s.day, value: s.followers })),
      viewsLabel: fbLabel(k), views: p.daily.map((x) => ({ day: x.day, value: fbVal(x, k) })), finalThrough: d.fb_final_through,
      likes: p.metrics.includes('page_post_engagements') ? fbSum(cur, 'page_post_engagements') : null, likesNote: 'engagements 28d',
      posts: p.posts.map((m) => ({ title: m.message ?? '', url: m.permalink, thumb: m.picture, at: m.created_at })),
      lastSynced: p.last_synced_at, error: p.last_error, cls: 'fb',
    });
  }
  for (const a of d.tiktok) {
    out.push({
      key: `tt:${a.id}`, platform: 'tiktok', name: a.display_name, handle: a.username ? `@${a.username}` : '', avatar: a.avatar, href: `#/tt/${encodeURIComponent(a.id)}`,
      audience: a.followers, audienceLabel: 'Followers', audienceSeries: a.snapshots.map((s) => ({ day: s.day, value: s.followers })),
      viewsLabel: 'Views gained', views: a.daily.map((x) => ({ day: x.day, value: x.views })), finalThrough: null,
      likes: a.likes, likesNote: 'all-time',
      posts: a.videos.map((v) => ({ title: v.title ?? '', url: v.share_url, thumb: v.cover, at: v.created_at })),
      lastSynced: a.last_synced_at, error: a.last_error, cls: 'tt',
    });
  }
  out.sort((x, y) => PLATFORM[x.platform].order - PLATFORM[y.platform].order);
  // First account on a platform wears the platform color; extra accounts get the next unused palette slot,
  // so two channels never share a color.
  const seen = new Set();
  let extra = 0;
  for (const a of out) {
    if (seen.has(a.platform)) a.cls = `x${(extra++ % 4) + 1}`;
    seen.add(a.platform);
  }
  return out;
}

// Per-viewer UI preferences (convenience only; the page works without storage).
/** @param {string} key @param {string} fallback */
function readPref(key, fallback) {
  try { return localStorage.getItem(`cm.${key}`) ?? fallback; } catch { return fallback; }
}
/** @param {string} key @param {string} value */
function writePref(key, value) {
  try { localStorage.setItem(`cm.${key}`, value); } catch { /* storage unavailable */ }
}

let rangeDays = Number(readPref('range', '28')) || 28;
/** @type {Set<string>} */
const hiddenSeries = new Set();
/** @type {{ key: 'name' | 'audience' | 'change' | 'views7' | 'views28' | 'likes' | 'posts', dir: 1 | -1 }} */
let monitorSort = { key: 'audience', dir: -1 };
let calMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
/** @type {string | null} */
let calSelected = null;

/** @param {'chart' | 'pulse' | 'calendar' | 'plus' | 'bulb' | 'chat' | 'list'} name */
function icon(name) {
  const paths = {
    chart: 'M3 13l4-4 3 3 6-6M3 17h14',
    pulse: 'M2 10h4l2-5 4 10 2-5h4',
    calendar: 'M4 5h12v12H4zM4 9h12M8 3v4M12 3v4',
    plus: 'M10 4v12M4 10h12',
    chat: 'M4 4h12v9H9l-4 3v-3H4z',
    list: 'M4 5h1M8 5h8M4 10h1M8 10h8M4 15h1M8 15h8',
    bulb: 'M7.5 13.5a5 5 0 1 1 5 0V15h-5zM8.5 17.5h3',
  };
  return s('svg', { viewBox: '0 0 20 20', width: 18, height: 18, class: 'nav-icon', 'aria-hidden': 'true' },
    s('path', { d: paths[name], fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
}

/** @param {Unified[]} u */
function sidebar(u) {
  const route = location.hash || '#/analytics';
  /** @param {string} href @param {string} label @param {'chart' | 'pulse' | 'calendar' | 'plus' | 'bulb' | 'chat' | 'list'} ic @param {number} [count] */
  const item = (href, label, ic, count = 0) => h('a', { class: `nav-item${route === href ? ' active' : ''}`, href, 'aria-current': route === href ? 'page' : null }, icon(ic), label, count ? h('span', { class: 'badge alert', title: `${count} unread` }, String(count)) : null);
  return h('nav', { class: 'sidebar', 'aria-label': 'Main' },
    h('a', { class: 'brand', href: '#/analytics' }, h('img', { src: '/icon.svg', alt: '' }), h('span', {}, 'Channel Manager')),
    h('div', { class: 'nav-group' },
      item('#/analytics', 'Analytics', 'chart'),
      item('#/insights', 'Insights', 'bulb'),
      item('#/ideas', 'Ideas', 'list'),
      item('#/comments', 'Comments', 'chat', data?.unseen_comments ?? 0),
      item('#/monitor', 'Monitor', 'pulse'),
      item('#/calendar', 'Calendar', 'calendar'),
      item('#/post', 'Post', 'plus'),
    ),
    u.length ? h('div', { class: 'nav-label' }, 'Accounts') : null,
    h('div', { class: 'nav-accounts' }, ...u.map((a) => h('a', { class: `nav-account${route === a.href ? ' active' : ''}`, href: a.href, title: `${a.name} · ${PLATFORM[a.platform].label}` },
      h('span', { class: `dot s-${a.cls}`, 'aria-hidden': 'true' }),
      h('span', { class: 'nav-account-name' }, a.name),
      h('span', { class: 'nav-account-plat' }, PLATFORM[a.platform].label),
    ))),
    item('#/add', 'Add account', 'plus'),
  );
}

/** @param {string} title @param {string} [subtitle] @param {Child} [extra] */
function pageHeader(title, subtitle, extra) {
  const accounts = data ? unify(data) : [];
  const lastSync = accounts.map((a) => a.lastSynced).filter((x) => x !== null).sort().at(-1);
  return h('div', { class: 'page-head' },
    h('div', {}, h('h1', {}, title), subtitle ? h('p', { class: 'page-sub' }, subtitle) : null),
    h('div', { class: 'spacer' }),
    extra ?? null,
    lastSync ? h('span', { class: 'synced' }, `Synced ${ago(lastSync)}`) : null,
    accounts.length ? h('button', { class: 'btn', onclick: syncNow, disabled: syncing }, syncing ? 'Syncing…' : 'Sync now') : null,
  );
}

/** @param {number[]} options @param {number} value @param {(v: number) => void} onChange */
function rangeControl(options, value, onChange) {
  return h('div', { class: 'segmented', role: 'group', 'aria-label': 'Date range' },
    ...options.map((o) => h('button', { class: o === value ? 'on' : '', 'aria-pressed': String(o === value), onclick: () => onChange(o) }, `${o}d`)));
}

// ----- Analytics -----

/** @param {Unified[]} u */
function analyticsView(u) {
  const since = dayMinus(today(), rangeDays);
  const series = u.map((a) => ({
    key: a.key, cls: a.cls, label: `${PLATFORM[a.platform].label} · ${a.name}`,
    // Extra accounts on the same platform are labelled by name so end labels stay unambiguous.
    short: a.cls.startsWith('x') ? (a.name.length > 14 ? `${a.name.slice(0, 13)}…` : a.name) : PLATFORM[a.platform].label,
    points: a.views.filter((p) => p.day > since), finalThrough: a.finalThrough,
  }));
  const visible = series.filter((x) => !hiddenSeries.has(x.key));
  const byChannel = u.map((a) => ({ a, v: total(a.views.filter((p) => p.day > since)) })).sort((x, y) => y.v - x.v);
  const maxV = Math.max(1, ...byChannel.map((x) => x.v));
  const audienceNow = sum(u, (a) => a.audience ?? 0);
  const audienceGain = sum(u, (a) => {
    const pts = a.audienceSeries.filter((p) => p.day > since);
    const first = pts[0];
    const last = pts.at(-1);
    return first && last ? last.value - first.value : 0;
  });

  return h('div', { class: 'view' },
    pageHeader('Analytics', 'Graphs across all your channels', rangeControl([7, 28, 90], rangeDays, (v) => { rangeDays = v; writePref('range', String(v)); render(); })),
    h('div', { class: 'kpis' },
      stat(`Views · ${rangeDays}d`, fmt(sum(byChannel, (x) => x.v)), null, 'all channels'),
      stat('Audience', fmt(audienceNow), audienceGain ? { text: `${signed(audienceGain)} in ${rangeDays}d`, dir: audienceGain >= 0 ? 'up' : 'down' } : null, 'subscribers + followers'),
      stat('Channels', String(u.length), null, [...new Set(u.map((a) => PLATFORM[a.platform].label))].join(' · ')),
      stat(`Posts · ${rangeDays}d`, fmt(sum(u, (a) => a.posts.filter((p) => localDayOf(p.at) > since).length)), null, 'across platforms'),
    ),
    h('section', { class: 'panel' },
      h('div', { class: 'panel-head' }, h('h2', {}, 'Views per day'), h('span', { class: 'hint' }, 'Click a channel to show or hide it · hover for daily values')),
      h('div', { class: 'panel-body' },
        h('div', { class: 'legend toggles', role: 'group', 'aria-label': 'Channels' }, ...series.map((x) => h('button', {
          class: `chip${hiddenSeries.has(x.key) ? ' off' : ''}`, 'aria-pressed': String(!hiddenSeries.has(x.key)),
          onclick: () => { if (hiddenSeries.has(x.key)) hiddenSeries.delete(x.key); else hiddenSeries.add(x.key); render(); },
        }, h('span', { class: `sw s-${x.cls}` }), x.label))),
        visible.length && visible.some((x) => x.points.length)
          ? multiLineChart(visible, `Views per day, last ${rangeDays} days`)
          : h('p', { class: 'muted' }, visible.length ? 'No view data in this range yet.' : 'All channels are hidden. Click one above to show it.'),
        h('p', { class: 'chart-note' }, 'Dashed: recent days the platform is still finalizing. TikTok shows views gained between daily syncs. Values are each platform’s own definition of a view.'),
      ),
    ),
    h('div', { class: 'two-col' },
      h('section', { class: 'panel' },
        h('div', { class: 'panel-head' }, h('h2', {}, `Views by channel · ${rangeDays}d`)),
        h('div', { class: 'panel-body bars' }, ...byChannel.map(({ a, v }) => h('a', { class: 'bar-row', href: a.href },
          h('span', { class: 'bar-label' }, h('span', { class: `dot s-${a.cls}` }), `${PLATFORM[a.platform].label} · ${a.name}`),
          h('span', { class: 'bar-track' }, barFill(v / maxV, a.cls)),
          h('span', { class: 'bar-value num' }, fmt(v)),
        ))),
      ),
      h('section', { class: 'panel' },
        h('div', { class: 'panel-head' }, h('h2', {}, 'Audience growth'), h('span', { class: 'hint' }, 'Subscribers / followers per channel')),
        h('div', { class: 'panel-body multiples' }, ...u.map((a) => {
          const pts = a.audienceSeries.filter((p) => p.day > since);
          return h('div', { class: 'multiple' },
            h('div', { class: 'multiple-head' }, h('span', { class: `dot s-${a.cls}` }), h('span', {}, `${PLATFORM[a.platform].label} · ${a.name}`), h('span', { class: 'spacer' }), h('strong', { class: 'num' }, fmt(a.audience))),
            pts.length >= 2 ? sparkline(pts.map((p) => p.value), a.cls) : h('p', { class: 'muted small' }, 'History builds up with each daily sync.'),
          );
        })),
      ),
    ),
  );
}

/** @param {number} frac @param {string} cls */
function barFill(frac, cls) {
  const el = h('span', { class: `bar-fill s-${cls}` });
  el.style.width = `${Math.max(frac > 0 ? 2 : 0, Math.round(frac * 100))}%`;
  return el;
}

/**
 * Multi-series line chart: one shared axis (all series are daily views), crosshair tooltip listing every
 * visible series, direct end labels (≤ 4 series), dashed partial tails.
 * @param {{ key: string, cls: string, label: string, short: string, points: Point[], finalThrough: string | null }[]} series
 * @param {string} label
 */
function multiLineChart(series, label) {
  const days = [...new Set(series.flatMap((x) => x.points.map((p) => p.day)))].sort();
  return chartShell(label, (width, tip) => {
    const m = { ...M, r: series.length <= 4 ? 84 : 12 };
    const n = days.length;
    const iw = width - m.l - m.r;
    const ih = CHART_H - m.t - m.b;
    const scale = niceScale(0, Math.max(1, ...series.flatMap((x) => x.points.map((p) => p.value))));
    const idx = new Map(days.map((d, i) => [d, i]));
    /** @param {number} i */
    const x = (i) => m.l + (n <= 1 ? iw / 2 : (i / (n - 1)) * iw);
    /** @param {number} v */
    const y = (v) => m.t + ih - (v / scale.max) * ih;
    const svg = s('svg', { width, height: CHART_H, viewBox: `0 0 ${width} ${CHART_H}` }, yGrid(width - m.r + M.r, scale, y), xLabels(days, x));

    /** @type {{ x: number, y: number, text: string }[]} */
    const ends = [];
    for (const ser of series) {
      const pts = ser.points.map((p) => ({ i: idx.get(p.day) ?? 0, v: p.value, day: p.day }));
      if (!pts.length) continue;
      const split = ser.finalThrough === null ? pts.length - 1 : pts.findLastIndex((p) => p.day <= (ser.finalThrough ?? ''));
      /** @param {typeof pts} part */
      const path = (part) => part.map((p, k) => `${k ? 'L' : 'M'}${x(p.i)},${y(p.v)}`).join('');
      if (split >= 0) svg.append(s('path', { class: `line s-${ser.cls}`, d: path(pts.slice(0, split + 1)) }));
      if (split < pts.length - 1) svg.append(s('path', { class: `line partial s-${ser.cls}`, d: path(pts.slice(Math.max(0, split))) }));
      const last = pts.at(-1);
      // Label at the series' own last day, so a platform whose data stops early isn't read as today's value.
      if (last) ends.push({ x: x(last.i), y: y(last.v), text: ser.short });
    }
    // Direct labels at line ends, nudged apart so they never collide.
    if (series.length <= 4) {
      ends.sort((a, b) => a.y - b.y);
      for (let i = 1; i < ends.length; i++) {
        const prev = ends[i - 1];
        const cur = ends[i];
        if (prev && cur && cur.y - prev.y < 13) cur.y = prev.y + 13;
      }
      for (const e of ends) svg.append(s('text', { class: 'end-label', x: e.x + 8, y: e.y + 4 }, document.createTextNode(e.text)));
    }

    const guide = s('line', { class: 'guide', y1: m.t, y2: m.t + ih, visibility: 'hidden' });
    const hit = s('rect', { class: 'hit', x: m.l, y: m.t, width: iw, height: ih });
    svg.append(guide, hit);
    hit.addEventListener('pointermove', (e) => {
      if (!(e instanceof PointerEvent) || n === 0) return;
      const px = e.clientX - svg.getBoundingClientRect().left;
      const i = Math.min(n - 1, Math.max(0, Math.round(((px - m.l) / iw) * Math.max(1, n - 1))));
      const day = days[i];
      if (!day) return;
      guide.setAttribute('x1', String(x(i)));
      guide.setAttribute('x2', String(x(i)));
      guide.setAttribute('visibility', 'visible');
      const lines = series
        .map((ser) => ({ ser, v: ser.points.find((p) => p.day === day)?.value }))
        .filter((r) => r.v !== undefined)
        .sort((a, b) => (b.v ?? 0) - (a.v ?? 0))
        .map((r) => `${r.ser.short}: ${fmt(r.v)}${r.ser.finalThrough !== null && day > (r.ser.finalThrough ?? '') ? ' (updating)' : ''}`);
      showTip(tip, x(i), width, [shortDate(day), ...(lines.length ? lines : ['No data'])]);
      tip.style.top = `${m.t}px`;
      tip.style.transform = 'none';
    });
    hit.addEventListener('pointerleave', () => { guide.setAttribute('visibility', 'hidden'); tip.hidden = true; });
    return svg;
  });
}

// ----- Monitor -----

/** @param {Unified[]} u */
function monitorView(u) {
  const rows = u.map((a) => {
    const last = a.audienceSeries.at(-1);
    const older = last ? [...a.audienceSeries].reverse().find((p) => p.day <= dayMinus(last.day, 7)) : undefined;
    return {
      a,
      audience: a.audience,
      change: last && older ? last.value - older.value : null,
      views7: total(lastDays(a.views, 7)),
      views28: total(lastDays(a.views, 28)),
      likes: a.likes,
      posts: a.posts.filter((p) => localDayOf(p.at) > dayMinus(today(), 28)).length,
    };
  });
  const { key, dir } = monitorSort;
  rows.sort((r1, r2) => {
    if (key === 'name') return dir * r1.a.name.localeCompare(r2.a.name);
    return dir * ((r1[key] ?? -Infinity) - (r2[key] ?? -Infinity));
  });
  /** @param {typeof key} k @param {string} label */
  const th = (k, label) => h('th', { 'aria-sort': key === k ? (dir > 0 ? 'ascending' : 'descending') : 'none' },
    h('button', { class: 'sort', onclick: () => { monitorSort = { key: k, dir: key === k ? (dir === 1 ? -1 : 1) : (k === 'name' ? 1 : -1) }; render(); } },
      label, key === k ? (dir > 0 ? ' ↑' : ' ↓') : ''));

  return h('div', { class: 'view' },
    pageHeader('Monitor', 'Likes, views and audience across all channels · refreshes every 5 minutes'),
    h('div', { class: 'kpis' },
      stat('Total audience', fmt(sum(rows, (r) => r.audience ?? 0)), null, 'subscribers + followers'),
      stat('Audience · 7d', signed(sum(rows, (r) => r.change ?? 0)), null, 'net change'),
      stat('Views · 7d', fmt(sum(rows, (r) => r.views7)), null, 'includes days still updating'),
      stat('Views · 28d', fmt(sum(rows, (r) => r.views28))),
      stat('Posts · 28d', fmt(sum(rows, (r) => r.posts))),
    ),
    h('section', { class: 'panel' },
      h('div', { class: 'panel-head' }, h('h2', {}, 'All channels'), h('span', { class: 'hint' }, 'Click a column to sort')),
      h('div', { class: 'table-wrap' },
        h('table', { class: 'monitor' },
          h('thead', {}, h('tr', {}, th('name', 'Channel'), th('audience', 'Audience'), th('change', '7d change'), th('views7', 'Views 7d'), th('views28', 'Views 28d'), th('likes', 'Likes'), th('posts', 'Posts 28d'), h('th', {}, 'Status'))),
          h('tbody', {}, ...rows.map((r) => h('tr', {},
            h('td', {}, h('a', { class: 'chan-cell', href: r.a.href }, avatar(r.a.avatar),
              h('span', {}, h('span', { class: 'name' }, r.a.name), h('span', { class: 'handle' }, h('span', { class: `dot s-${r.a.cls}` }), ` ${PLATFORM[r.a.platform].label} ${r.a.handle}`)))),
            h('td', {}, fmt(r.audience), h('div', { class: 'cell-note' }, r.a.audienceLabel.toLowerCase())),
            h('td', { class: r.change === null ? '' : r.change >= 0 ? 'delta up' : 'delta down' }, r.change === null ? '—' : signed(r.change)),
            h('td', {}, fmt(r.views7), h('div', { class: 'cell-note' }, r.a.viewsLabel.toLowerCase())),
            h('td', {}, fmt(r.views28)),
            h('td', {}, fmt(r.likes), h('div', { class: 'cell-note' }, r.a.likesNote)),
            h('td', {}, fmt(r.posts)),
            h('td', {}, r.a.error
              ? h('span', { class: 'badge error', title: r.a.error }, r.a.lastSynced ? 'Partial' : 'Error')
              : h('span', { class: 'muted small' }, r.a.lastSynced ? `synced ${ago(r.a.lastSynced)}` : 'syncing…')),
          ))),
        ),
      ),
    ),
  );
}

// ----- Calendar -----

/** @param {Unified[]} u */
function calendarView(u) {
  /** @type {Map<string, { a: Unified, p: PostItem }[]>} */
  const byDay = new Map();
  for (const a of u) for (const p of a.posts) {
    const day = localDayOf(p.at);
    byDay.set(day, [...(byDay.get(day) ?? []), { a, p }]);
  }
  const y = calMonth.getFullYear();
  const mo = calMonth.getMonth();
  const first = new Date(y, mo, 1);
  const daysInMonth = new Date(y, mo + 1, 0).getDate();
  const monthKey = `${y}-${String(mo + 1).padStart(2, '0')}`;
  const monthPosts = [...byDay.entries()].filter(([d]) => d.startsWith(monthKey));
  const activeDays = monthPosts.length;
  let streak = 0;
  let best = 0;
  for (let dd = 1; dd <= daysInMonth; dd++) {
    streak = byDay.has(`${monthKey}-${String(dd).padStart(2, '0')}`) ? streak + 1 : 0;
    best = Math.max(best, streak);
  }
  const perPlatform = Object.values(PLATFORM).map((pl) => ({ pl, n: sum(monthPosts, ([, items]) => items.filter((i) => PLATFORM[i.a.platform] === pl).length) }));
  /** @param {number} delta */
  const shift = (delta) => { calMonth = new Date(y, mo + delta, 1); calSelected = null; render(); };

  /** @type {HTMLElement[]} */
  const cells = [];
  for (let i = 0; i < first.getDay(); i++) cells.push(h('div', { class: 'cal-cell empty', 'aria-hidden': 'true' }));
  for (let dd = 1; dd <= daysInMonth; dd++) {
    const day = `${monthKey}-${String(dd).padStart(2, '0')}`;
    const items = byDay.get(day) ?? [];
    const counts = Object.values(PLATFORM).map((pl) => ({ pl, n: items.filter((i) => PLATFORM[i.a.platform] === pl).length })).filter((c) => c.n);
    const level = Math.min(4, items.length);
    cells.push(h('button', {
      class: `cal-cell l${level}${day === today() ? ' today' : ''}${day === calSelected ? ' selected' : ''}`,
      'aria-label': `${longDate(`${day}T12:00:00`)}: ${items.length} post${items.length === 1 ? '' : 's'}`,
      onclick: () => { calSelected = calSelected === day ? null : day; render(); },
    },
      h('span', { class: 'cal-day num' }, String(dd)),
      h('span', { class: 'cal-chips' }, ...counts.map((c) => h('span', { class: 'cal-chip', title: `${c.n} on ${c.pl.label}` }, h('span', { class: `dot s-${c.pl.cls}` }), String(c.n)))),
    ));
  }
  const selectedItems = calSelected ? (byDay.get(calSelected) ?? []).sort((p1, p2) => p1.p.at.localeCompare(p2.p.at)) : [];

  return h('div', { class: 'view' },
    pageHeader('Calendar', 'When you have been posting'),
    h('div', { class: 'kpis' },
      stat('Posts this month', fmt(sum(monthPosts, ([, items]) => items.length))),
      stat('Active days', `${activeDays} / ${daysInMonth}`),
      stat('Longest streak', `${best} day${best === 1 ? '' : 's'}`, null, 'consecutive posting days'),
      ...perPlatform.filter((x) => u.some((a) => PLATFORM[a.platform] === x.pl)).map((x) => stat(x.pl.label, fmt(x.n), null, 'posts this month')),
    ),
    h('section', { class: 'panel' },
      h('div', { class: 'panel-head cal-head' },
        h('button', { class: 'btn quiet', onclick: () => shift(-1), 'aria-label': 'Previous month' }, '‹'),
        h('h2', {}, first.toLocaleDateString('en', { month: 'long', year: 'numeric' })),
        h('button', { class: 'btn quiet', onclick: () => shift(1), 'aria-label': 'Next month' }, '›'),
        h('div', { class: 'spacer' }),
        h('div', { class: 'legend' }, ...Object.values(PLATFORM).filter((pl) => u.some((a) => PLATFORM[a.platform] === pl)).map((pl) => h('span', {}, h('span', { class: `sw s-${pl.cls}` }), pl.label))),
        h('button', { class: 'btn', onclick: () => { calMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1); calSelected = today(); render(); } }, 'Today'),
      ),
      h('div', { class: 'panel-body' },
        h('div', { class: 'cal-grid cal-weekdays', 'aria-hidden': 'true' }, ...['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((wd) => h('div', {}, wd))),
        h('div', { class: 'cal-grid' }, ...cells),
        h('p', { class: 'chart-note' }, 'Shading shows how many posts went out that day. Based on the recent posts each platform returns (YouTube 50, Instagram and Facebook 25, TikTok 40).'),
      ),
    ),
    calSelected
      ? h('section', { class: 'panel' },
        h('div', { class: 'panel-head' }, h('h2', {}, longDate(`${calSelected}T12:00:00`)), h('span', { class: 'hint' }, `${selectedItems.length} post${selectedItems.length === 1 ? '' : 's'}`)),
        selectedItems.length
          ? h('ul', { class: 'post-list' }, ...selectedItems.map(({ a, p }) => {
            const t0 = p.title.replace(/\s+/g, ' ').trim();
            const text = t0 ? (t0.length > 90 ? `${t0.slice(0, 90)}…` : t0) : '(no caption)';
            return h('li', {},
              p.thumb ? h('img', { src: p.thumb, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }) : h('span', { class: 'thumb-fallback' }),
              h('div', {},
                p.url ? h('a', { href: p.url, target: '_blank', rel: 'noopener' }, text) : h('span', {}, text),
                h('div', { class: 'handle' }, h('span', { class: `dot s-${a.cls}` }), ` ${PLATFORM[a.platform].label} · ${a.name} · ${new Date(p.at).toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' })}`)),
            );
          }))
          : h('div', { class: 'panel-body muted' }, 'No posts on this day.'),
      )
      : null,
  );
}

// ----- Post (publishing) -----

/** @typedef {{ platform: Platform, account_id: string, name: string, privacy: string[] }} PostTargetOption */
/** @typedef {{ id: number, platform: Platform, account_id: string, privacy: string, status: string, url: string | null, error: string | null }} PostTargetRow */
/** @typedef {{ id: number, video_path: string, title: string, description: string, tags: string[], scheduled_at: string | null, approved_at: string | null, size_bytes: number | null, duration_sec: number | null, width: number | null, height: number | null, created_at: string, targets: PostTargetRow[], warnings?: { level: 'block' | 'warn', message: string }[] }} PostRow */

/** @typedef {{ nickname: string, username: string | null, avatarUrl: string | null, privacyOptions: string[], commentDisabled: boolean, duetDisabled: boolean, stitchDisabled: boolean, maxDurationSec: number }} TikTokCreator */

/** @type {{ targets: PostTargetOption[], posts: PostRow[], creators: Record<string, TikTokCreator | { error: string }> } | null} */
let posting = null;
let postPoll = 0;

/** Publishing data lives outside the dashboard payload; same-origin JSON from our own server. */
async function loadPosting() {
  const [t, p] = await Promise.all([fetch('/api/post-targets'), fetch('/api/posts')]);
  /** @type {unknown} */ const targets = await t.json();
  /** @type {unknown} */ const posts = await p.json();
  /** @type {PostTargetOption[]} */
  const targetList = Array.isArray(targets) ? targets : [];
  // Creator info is cached across reloads so the 10 s poll doesn't refetch it.
  const creators = posting?.creators ?? {};
  await Promise.all(targetList.filter((tg) => tg.platform === 'tiktok' && !(tg.account_id in creators)).map(async (tg) => {
    try {
      const res = await fetch(`/api/tiktok/creator-info?account_id=${encodeURIComponent(tg.account_id)}`);
      if (!res.ok) { creators[tg.account_id] = { error: await errorText(res) }; return; }
      /** @type {TikTokCreator} */ const info = await res.json();
      creators[tg.account_id] = info;
    } catch {
      creators[tg.account_id] = { error: 'could not reach the server' };
    }
  }));
  posting = { targets: targetList, posts: Array.isArray(posts) ? posts : [], creators };
  // render() rebuilds the New post form; carry over what the user typed, picked and focused.
  /** @param {Element} el @returns {el is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement} */
  const isField = (el) => (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) && el.name !== '' && el.type !== 'file';
  /** @type {Map<string, string | boolean>} */ const saved = new Map();
  const oldForm = document.querySelector('form.post-form');
  const active = document.activeElement;
  /** @type {{ name: string, start: number | null, end: number | null } | null} */
  let focus = null;
  if (oldForm instanceof HTMLFormElement) {
    for (const el of oldForm.elements) {
      if (!isField(el)) continue;
      saved.set(el.name, el instanceof HTMLInputElement && el.type === 'checkbox' ? el.checked : el.value);
      if (el === active) focus = { name: el.name, start: 'selectionStart' in el ? el.selectionStart : null, end: 'selectionEnd' in el ? el.selectionEnd : null };
    }
  }
  render();
  const newForm = document.querySelector('form.post-form');
  if (newForm instanceof HTMLFormElement && saved.size > 0) {
    /** @type {(HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement)[]} */ const restored = [];
    for (const el of newForm.elements) {
      const v = isField(el) ? saved.get(el.name) : undefined;
      if (!isField(el) || v === undefined) continue;
      if (typeof v === 'boolean' && el instanceof HTMLInputElement) el.checked = v;
      else if (typeof v === 'string') el.value = v;
      restored.push(el);
    }
    // syncTikTok listens for change on each .tt-target row; re-run it for the restored rows.
    for (const el of restored) {
      if (el.closest('.tt-target') && (el instanceof HTMLSelectElement || (el instanceof HTMLInputElement && el.type === 'checkbox'))) el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const target = focus ? restored.find((el) => el.name === focus?.name) : undefined;
    if (target && focus) {
      target.focus();
      if (focus.start !== null && focus.end !== null && !(target instanceof HTMLSelectElement)) target.setSelectionRange(focus.start, focus.end);
    }
  }
  clearTimeout(postPoll);
  const busy = posting.posts.some((x) => x.targets.some((tg) => ['waiting', 'uploading', 'processing'].includes(tg.status)));
  if (busy && location.hash === '#/post') postPoll = window.setTimeout(() => { void loadPosting(); }, 10_000);
}

/** @param {string} url @param {'POST' | 'DELETE'} method @param {unknown} [body] */
async function postAction(url, method, body) {
  const res = await fetch(url, body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) notice = { text: await errorText(res), warn: true };
  await loadPosting();
}

/** @param {SubmitEvent} e */
async function submitDraft(e) {
  e.preventDefault();
  const form = e.currentTarget;
  if (!(form instanceof HTMLFormElement) || !posting) return;
  const fd = new FormData(form);
  const val = (/** @type {string} */ k) => String(fd.get(k) ?? '').trim();
  const targets = posting.targets
    .filter((t) => fd.get(`use:${t.platform}:${t.account_id}`) === 'on')
    .map((t) => {
      const base = { platform: t.platform, account_id: t.account_id, privacy: val(`privacy:${t.platform}:${t.account_id}`) || null };
      if (t.platform !== 'tiktok' || base.privacy === 'DRAFT') return base;
      const on = (/** @type {string} */ k) => fd.get(`${k}:${t.account_id}`) === 'on';
      const disclose = on('tt_disclose');
      return { ...base, allow_comment: on('tt_comment'), allow_duet: on('tt_duet'), allow_stitch: on('tt_stitch'),
        disclose_content: disclose, brand_organic: disclose && on('tt_brand'), branded_content: disclose && on('tt_branded') };
    });
  const when = val('scheduled_at');
  const res = await fetch('/api/posts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      video_path: val('video_path'), title: val('title'), description: val('description'),
      tags: val('tags').split(',').map((x) => x.trim()).filter(Boolean),
      scheduled_at: when ? new Date(when).toISOString() : null, targets,
    }),
  });
  if (!res.ok) {
    notice = { text: await errorText(res), warn: true };
    render();
    return;
  }
  notice = { text: 'Draft saved. Review it below, then click Approve & publish.', warn: false };
  form.reset();
  await loadPosting();
}

const STATUS_LABEL = /** @type {Record<string, string>} */ ({
  draft: 'Draft', waiting: 'Queued', uploading: 'Uploading…', processing: 'Processing…', scheduled: 'Scheduled', published: 'Published', failed: 'Failed', replaced: 'Replaced',
});

/** @param {string} p */
function privacyLabel(p) {
  /** @type {Record<string, string>} */
  const labels = { private: 'Private', unlisted: 'Unlisted', public: 'Public', draft: 'Draft (not published)', DRAFT: 'Send to TikTok drafts', SELF_ONLY: 'Only me',
    MUTUAL_FOLLOW_FRIENDS: 'Friends', FOLLOWER_OF_CREATOR: 'Followers', PUBLIC_TO_EVERYONE: 'Everyone' };
  return labels[p] ?? p;
}

const TIKTOK_MUSIC_URL = 'https://www.tiktok.com/legal/page/global/music-usage-confirmation/en';
const TIKTOK_BC_URL = 'https://www.tiktok.com/legal/page/global/bc-policy/en';

/** @param {boolean} branded @returns {(string | HTMLElement)[]} */
function ttConsent(branded) {
  const link = (/** @type {string} */ href, /** @type {string} */ text) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
  return branded
    ? ['By posting, you agree to TikTok\'s ', link(TIKTOK_BC_URL, 'Branded Content Policy'), ' and ', link(TIKTOK_MUSIC_URL, 'Music Usage Confirmation'), '.']
    : ['By posting, you agree to TikTok\'s ', link(TIKTOK_MUSIC_URL, 'Music Usage Confirmation'), '.'];
}

/** @param {string} name @param {string} label @param {boolean} [disabled] */
function ttCheck(name, label, disabled = false) {
  return h('div', {}, h('label', { class: 'check' }, h('input', { type: 'checkbox', name, disabled }), ` ${label}`,
    disabled ? h('span', { class: 'muted small' }, ' (off in your TikTok settings)') : null));
}

/**
 * Updates one TikTok target's options in place; render() would wipe what the user typed.
 * @param {HTMLElement} wrap the .tt-target element
 */
function syncTikTok(wrap) {
  const select = wrap.querySelector('select');
  const direct = wrap.querySelector('.tt-direct');
  const brands = wrap.querySelector('.tt-brands');
  const status = wrap.querySelector('.tt-status');
  const disclose = wrap.querySelector('input[name^="tt_disclose:"]');
  const brand = wrap.querySelector('input[name^="tt_brand:"]');
  const branded = wrap.querySelector('input[name^="tt_branded:"]');
  if (!(select instanceof HTMLSelectElement) || !(direct instanceof HTMLElement) || !(brands instanceof HTMLElement) || !(status instanceof HTMLElement)
    || !(disclose instanceof HTMLInputElement) || !(brand instanceof HTMLInputElement) || !(branded instanceof HTMLInputElement)) return;
  const bc = disclose.checked && branded.checked;
  brands.hidden = !disclose.checked;
  status.textContent = bc ? 'Your video will be labeled "Paid partnership".'
    : brand.checked ? 'Your video will be labeled "Promotional content".' : 'Choose "Your brand", "Branded content" or both.';
  for (const o of select.options) {
    if (o.value !== 'SELF_ONLY') continue;
    o.disabled = bc;
    o.title = bc ? 'Branded content can\'t be private' : '';
  }
  if (bc && select.value === 'SELF_ONLY') select.value = '';
  direct.hidden = select.value === '' || select.value === 'DRAFT';
  wrap.dataset.branded = bc && !direct.hidden ? '1' : '';
  const form = wrap.closest('form');
  const consent = form?.querySelector('.tt-consent');
  if (form && consent) consent.replaceChildren(...ttConsent(form.querySelector('.tt-target[data-branded="1"]') !== null));
}

/** @param {PostTargetOption} t @param {TikTokCreator | { error: string } | undefined} creator */
function tiktokBlock(t, creator) {
  const id = t.account_id;
  const info = creator && !('error' in creator) ? creator : null;
  const error = creator && 'error' in creator ? creator.error : null;
  return h('div', { class: 'tt-options', style: 'margin:4px 0 12px 24px' },
    info
      ? h('div', { class: 'small' }, 'Posting as ',
        info.avatarUrl ? h('img', { src: info.avatarUrl, alt: '', width: 24, height: 24, referrerpolicy: 'no-referrer', style: 'border-radius:50%;vertical-align:middle' }) : null,
        ` ${info.nickname}${info.username ? ` (@${info.username})` : ''}`)
      : error !== null ? h('div', { class: 'muted small' }, `Direct posting unavailable: ${error}. "Send to TikTok drafts" still works.`) : null,
    h('div', { class: 'tt-direct', hidden: true },
      ttCheck(`tt_comment:${id}`, 'Allow comments', info?.commentDisabled === true),
      ttCheck(`tt_duet:${id}`, 'Allow Duet', info?.duetDisabled === true),
      ttCheck(`tt_stitch:${id}`, 'Allow Stitch', info?.stitchDisabled === true),
      ttCheck(`tt_disclose:${id}`, 'Disclose video content'),
      h('div', { class: 'tt-brands', hidden: true, style: 'margin-left:24px' },
        ttCheck(`tt_brand:${id}`, 'Your brand'),
        ttCheck(`tt_branded:${id}`, 'Branded content'),
        h('div', { class: 'muted small tt-status' }, 'Choose "Your brand", "Branded content" or both.')),
      info && info.maxDurationSec > 0 ? h('div', { class: 'muted small' }, `This account can post videos up to ${info.maxDurationSec} seconds.`) : null,
    ),
  );
}

function postView() {
  if (!posting) {
    void loadPosting();
    return h('div', { class: 'view' }, pageHeader('Post'), h('p', { class: 'loading' }, 'Loading…'));
  }
  const hasTikTok = posting.targets.some((t) => t.platform === 'tiktok');
  return h('div', { class: 'view' },
    pageHeader('Post', 'Upload a video to your channels. Claude can prepare drafts; nothing goes live until you approve it.'),
    h('section', { class: 'panel' },
      h('div', { class: 'panel-head' }, h('h2', {}, 'New post')),
      h('form', { class: 'panel-body stack post-form', onsubmit: (e) => { if (e instanceof SubmitEvent) void submitDraft(e); } },
        h('label', { class: 'field' }, h('span', {}, 'Video file on this PC (.mp4 or .mov, full path)'),
          h('input', { name: 'video_path', required: true, placeholder: 'C:\\Users\\you\\Videos\\clip.mp4', spellcheck: 'false' })),
        h('label', { class: 'field' }, h('span', {}, 'Title (max 100)'), h('input', { name: 'title', required: true, maxlength: 100 })),
        h('label', { class: 'field' }, h('span', {}, 'Description / caption'), h('textarea', { name: 'description', rows: 4, maxlength: 5000 })),
        h('div', { class: 'row-2' },
          h('label', { class: 'field' }, h('span', {}, 'Tags (comma-separated; become hashtags)'), h('input', { name: 'tags', placeholder: 'gaming, clutch' })),
          h('label', { class: 'field' }, h('span', {}, 'Schedule (optional; public YouTube and Facebook upload right away and go live on their own, others need your PC on)'), h('input', { name: 'scheduled_at', type: 'datetime-local' })),
        ),
        h('fieldset', { class: 'targets' }, h('legend', {}, 'Post to'),
          ...posting.targets.map((t) => {
            const creator = posting?.creators[t.account_id];
            // With creator info, offer DRAFT plus only what this account may use.
            const info = t.platform === 'tiktok' && creator && !('error' in creator) ? creator : null;
            const privacy = info ? t.privacy.filter((p) => p === 'DRAFT' || info.privacyOptions.includes(p)) : t.privacy;
            const row = h('div', { class: 'target-row' },
              h('label', { class: 'check' }, h('input', { type: 'checkbox', name: `use:${t.platform}:${t.account_id}` }),
                h('span', { class: `dot s-${PLATFORM[t.platform].cls}` }), ` ${PLATFORM[t.platform].label} · ${t.name}`),
              h('select', { name: `privacy:${t.platform}:${t.account_id}`, 'aria-label': `${PLATFORM[t.platform].label} privacy` },
                // TikTok rule: no default privacy. Others default to the first (safest) choice.
                ...(t.platform === 'tiktok' ? [h('option', { value: '' }, 'Choose who can see this…')] : []),
                ...privacy.map((p, i) => h('option', { value: p, selected: t.platform !== 'tiktok' && i === 0 }, privacyLabel(p)))),
            );
            return t.platform === 'tiktok'
              ? h('div', { class: 'tt-target', onchange: (e) => { if (e.currentTarget instanceof HTMLElement) syncTikTok(e.currentTarget); } }, row, tiktokBlock(t, creator))
              : row;
          }),
          posting.targets.length ? null : h('p', { class: 'muted' }, 'Connect an account first.'),
        ),
        hasTikTok
          ? h('div', {},
            h('p', { class: 'muted small tt-consent' }, ...ttConsent(false)),
            h('p', { class: 'muted small' }, 'Until TikTok approves this app, direct posts can only be "Only me".'))
          : null,
        h('div', {}, h('button', { class: 'btn primary', type: 'submit' }, 'Save draft')),
      ),
    ),
    h('section', { class: 'panel' },
      h('div', { class: 'panel-head' }, h('h2', {}, 'Posts'), h('span', { class: 'hint' }, 'Newest first · status updates automatically')),
      posting.posts.length
        ? h('ul', { class: 'post-queue' }, ...posting.posts.map(postItem))
        : h('div', { class: 'panel-body muted' }, 'No posts yet.'),
    ),
  );
}

/** @param {PostRow} p */
function postItem(p) {
  const file = p.video_path.split(/[\\/]/).at(-1) ?? p.video_path;
  const meta = [file, p.duration_sec ? `${Math.round(p.duration_sec)}s` : null, p.width && p.height ? `${p.width}×${p.height}` : null,
    p.size_bytes ? `${(p.size_bytes / 1e6).toFixed(1)} MB` : null, p.scheduled_at ? `scheduled ${new Date(p.scheduled_at).toLocaleString()}` : null].filter(Boolean).join(' · ');
  const warnings = p.warnings ?? [];
  const blocked = warnings.some((w) => w.level === 'block');
  const question = [`Publish “${p.title}” to ${p.targets.length} account(s)? This uploads it to the platforms.`, ...warnings.map((w) => `Check: ${w.message}`)].join('\n\n');
  const actions = p.approved_at === null
    ? [h('button', { class: blocked ? 'btn' : 'btn primary', onclick: () => { if (confirm(question)) void postAction(`/api/posts/${p.id}/approve`, 'POST', { force: blocked }); } }, blocked ? 'Publish anyway' : 'Approve & publish'),
      h('button', { class: 'btn quiet danger', onclick: () => { void postAction(`/api/posts/${p.id}`, 'DELETE'); } }, 'Delete')]
    : p.targets.some((t) => t.status === 'failed') ? [h('button', { class: 'btn', onclick: () => { void postAction(`/api/posts/${p.id}/retry`, 'POST'); } }, 'Retry failed')] : [];
  return h('li', {},
    h('div', { class: 'post-main' },
      h('div', { class: 'name' }, p.title),
      h('div', { class: 'muted small' }, meta),
      h('div', { class: 'post-targets' }, ...p.targets.map((t) => h('span', { class: `target-pill st-${t.status}`, title: t.error ?? '' },
        h('span', { class: `dot s-${PLATFORM[t.platform].cls}` }), ` ${PLATFORM[t.platform].label} · ${privacyLabel(t.privacy)} · `,
        t.url && (t.status === 'published' || t.status === 'scheduled') ? h('a', { href: t.url, target: '_blank', rel: 'noopener' }, `${STATUS_LABEL[t.status]} ↗`) : (STATUS_LABEL[t.status] ?? t.status)))),
      p.targets.some((t) => t.platform === 'tiktok' && (t.status === 'processing' || t.status === 'published'))
        ? h('div', { class: 'muted small' }, 'TikTok can take a few minutes to process the video before it shows on your profile.') : null,
      ...warnings.map((w) => h('div', { class: w.level === 'block' ? 'post-error' : 'post-warning' }, w.message)),
      ...p.targets.filter((t) => t.error).map((t) => h('div', { class: 'post-error' }, `${PLATFORM[t.platform].label}: ${t.error}`)),
    ),
    h('div', { class: 'post-actions' }, ...actions),
  );
}

// ---------- Insights: fair comparison, what works, retention, weekly report ----------

/** @typedef {{ kind: 'scored', ageHours: number, views: number, typical: number, ratio: number, verdict: 'above' | 'typical' | 'below', peers: number, exact: boolean } | { kind: 'too_new' } | { kind: 'no_data' }} Score */
/** @typedef {{ id: string, title: string, url: string | null, thumbnail: string | null, published_at: string, duration_sec: number | null, world: string | null, hook: string | null, views: number | null, score: Score, avg_pct: number | null, engaged_pct: number | null, retention: { hold3s: number, dropAtSec: number, dropPoints: number, end: number } | null, avg_sec: number | null, skip_pct: number | null }} ShortRow */
/** @typedef {{ group: string, n: number, lift: number, signal: 'too_little' | 'none' | 'early' | 'consistent' }} GroupInsight */
/** @typedef {{ shorts: ShortRow[], groups: Record<'world' | 'hook' | 'length' | 'time', GroupInsight[]> }} PlatformInsights */
/** @typedef {{ week: string, created_at: string, facts: string[], text: string | null, source: 'omniroute' | 'numbers' }} WeeklyReport */

/** @type {{ youtube: PlatformInsights, instagram: PlatformInsights, report: WeeklyReport | null } | null} */
let insightData = null;
/** @type {string | null} */
let insightError = null;
let insightLoading = false;
let reportBusy = false;
/** @type {'youtube' | 'instagram'} */
let insightPlatform = readPref('insights', 'youtube') === 'instagram' ? 'instagram' : 'youtube';
/** @type {{ id: string, points: { ratio: number, watch: number }[] } | null} */
let openCurve = null;

async function loadInsights() {
  if (insightLoading) return;
  insightLoading = true;
  try {
    const [i, r] = await Promise.all([fetch('/api/insights'), fetch('/api/report')]);
    if (!i.ok || !r.ok) throw new Error(await errorText(i.ok ? r : i));
    insightData = { ...await i.json(), report: await r.json() };
    insightError = null;
  } catch (err) {
    insightError = err instanceof Error ? err.message : String(err);
  }
  insightLoading = false;
  if (location.hash === '#/insights') render();
}

async function refreshReport() {
  reportBusy = true;
  render();
  const res = await fetch('/api/report', { method: 'POST' });
  if (res.ok && insightData) insightData.report = await res.json();
  else notice = { text: await errorText(res), warn: true };
  reportBusy = false;
  render();
}

/** @param {ShortRow} v */
async function toggleCurve(v) {
  if (openCurve?.id === v.id) openCurve = null;
  else {
    const res = await fetch(`/api/retention/${encodeURIComponent(v.id)}`);
    if (res.ok) openCurve = { id: v.id, points: await res.json() };
    else notice = { text: await errorText(res), warn: true };
  }
  render();
}

const times = (/** @type {number} */ n) => `${n.toFixed(n < 1 ? 2 : 1)}×`;
const pct = (/** @type {number | null} */ n) => (n === null ? '—' : `${n.toFixed(0)}%`);
const SIGNAL = /** @type {const} */ ({ consistent: 'Consistent', early: 'Early signal', none: 'No difference', too_little: 'Too few videos' });

/** @param {ShortRow} short */
function scoreCell({ score: v, published_at }) {
  if (v.kind === 'too_new') return h('span', { class: 'muted' }, 'Under a day old');
  if (v.kind === 'no_data') return h('span', { class: 'muted' }, Date.now() - Date.parse(published_at) < 3 * 86_400_000 ? 'Scored at 3 days' : 'Not enough data');
  const age = v.ageHours === 24 ? '1 day' : `${v.ageHours / 24} days`;
  return h('span', { title: `${fmt(v.views)} views at ${age} old. The median of ${v.peers} others was ${fmt(v.typical)}.${v.exact ? '' : ' Estimated from daily counts.'}` },
    h('span', { class: `verdict ${v.verdict}` }, `${v.exact ? '' : '≈ '}${times(v.ratio)}`), h('span', { class: 'cell-note' }, ` at ${age}`));
}

/** @param {string} title @param {GroupInsight[]} rows */
function groupPanel(title, rows) {
  return h('section', { class: 'panel' },
    h('div', { class: 'panel-head' }, h('h2', {}, title)),
    rows.length
      ? h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, ...['Group', 'Views vs usual', 'Videos', 'Evidence'].map((x) => h('th', {}, x)))),
        h('tbody', {}, ...rows.map((g) => h('tr', { class: g.signal === 'too_little' || g.signal === 'none' ? 'weak' : '' },
          h('td', {}, g.group), h('td', {}, times(g.lift)), h('td', {}, String(g.n)), h('td', {}, SIGNAL[g.signal]))))))
      : h('div', { class: 'panel-body muted' }, 'No scored videos yet.'));
}

/** @param {ShortRow} v @param {{ ratio: number, watch: number }[]} points */
function retentionChart(v, points) {
  const length = v.duration_sec ?? 0;
  if (points.length < 2 || !length) return h('p', { class: 'muted' }, 'YouTube has no retention curve for this video yet.');
  return chartShell(`Audience retention for ${v.title}`, (width, tip) => {
    const iw = width - M.l - M.r;
    const ih = CHART_H - M.t - M.b;
    const scale = niceScale(0, Math.max(100, ...points.map((p) => p.watch * 100)));
    const x = (/** @type {number} */ ratio) => M.l + ratio * iw;
    const y = (/** @type {number} */ value) => M.t + ih - ((value - scale.min) / (scale.max - scale.min)) * ih;
    const svg = s('svg', { width, height: CHART_H, viewBox: `0 0 ${width} ${CHART_H}` }, yGrid(width, scale, y));
    for (const [ratio, anchor] of /** @type {const} */ ([[0, 'start'], [0.5, 'middle'], [1, 'end']])) {
      svg.append(s('text', { class: 'axis-label', x: x(ratio), y: CHART_H - 8, 'text-anchor': anchor }, document.createTextNode(duration(ratio * length))));
    }
    svg.append(s('path', { class: 'line', d: points.map((p, i) => `${i ? 'L' : 'M'}${x(p.ratio)},${y(p.watch * 100)}`).join('') }));
    const hit = s('rect', { class: 'hit', x: M.l, y: M.t, width: iw, height: ih });
    hit.addEventListener('pointermove', (e) => {
      if (!(e instanceof PointerEvent)) return;
      const at = (e.clientX - svg.getBoundingClientRect().left - M.l) / iw;
      const p = points.reduce((a, b) => (Math.abs(b.ratio - at) < Math.abs(a.ratio - at) ? b : a));
      showTip(tip, x(p.ratio), width, [duration(p.ratio * length), `${Math.round(p.watch * 100)}% watching`]);
      tip.style.top = `${y(p.watch * 100) - 8}px`;
    });
    hit.addEventListener('pointerleave', () => { tip.hidden = true; });
    svg.append(hit);
    return svg;
  });
}

/** @param {ShortRow[]} shorts @param {boolean} yt */
function shortsTable(shorts, yt) {
  const heads = yt ? ['Short', 'Public since', 'Views', 'Vs usual', 'Avg watched', 'Engaged', 'At 3 s', 'Biggest drop']
    : ['Reel', 'Posted', 'Views', 'Vs usual', 'Avg watch time', 'Skipped in 3 s'];
  return h('section', { class: 'panel' },
    h('div', { class: 'panel-head' }, h('h2', {}, yt ? 'Shorts compared fairly' : 'Reels compared fairly'),
      h('span', { class: 'hint' }, 'Vs usual = views at the same age, against the median of your others. ≈ means estimated from daily counts.')),
    shorts.length ? h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ...heads.map((x) => h('th', {}, x)))),
      h('tbody', {}, ...shorts.flatMap((v) => {
        const r = v.retention;
        const cells = yt
          ? [pct(v.avg_pct), pct(v.engaged_pct), r ? pct(r.hold3s * 100) : '—', r ? h('button', { class: 'btn quiet', title: 'Show the retention curve', 'aria-expanded': String(openCurve?.id === v.id), onclick: () => { void toggleCurve(v); } }, `−${r.dropPoints} pts at ${duration(r.dropAtSec)} ${openCurve?.id === v.id ? '▴' : '▾'}`) : '—']
          : [v.avg_sec === null ? '—' : `${v.avg_sec.toFixed(1)} s`, v.skip_pct === null ? '—' : `${v.skip_pct.toFixed(1)}%`];
        const name = v.world && v.hook ? `${v.world}: ${v.hook}` : v.title;
        const row = h('tr', {},
          h('td', { title: v.title }, h('div', { class: 'video compact' },
            v.thumbnail ? h('img', { src: v.thumbnail, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', class: yt ? null : 'square' }) : null,
            v.url ? h('a', { href: v.url, target: '_blank', rel: 'noopener' }, name) : h('span', {}, name))),
          h('td', {}, longDate(v.published_at)), h('td', {}, fmt(v.views)), h('td', {}, scoreCell(v)), ...cells.map((c) => h('td', {}, c)));
        return openCurve?.id === v.id ? [row, h('tr', {}, h('td', { colspan: heads.length }, retentionChart(v, openCurve.points)))] : [row];
      }))))
      : h('div', { class: 'panel-body muted' }, 'Nothing published yet.'));
}

/** @param {WeeklyReport | null} r */
function reportPanel(r) {
  return h('section', { class: 'panel' },
    h('div', { class: 'panel-head' }, h('h2', {}, 'Weekly report'),
      r ? h('span', { class: 'hint' }, `Written ${longDate(r.created_at)}${r.source === 'omniroute' ? ' by OmniRoute from the numbers below' : ''}`) : null,
      h('div', { class: 'spacer' }),
      h('button', { class: 'btn', disabled: reportBusy, onclick: () => { void refreshReport(); } }, reportBusy ? 'Writing…' : 'Write again')),
    h('div', { class: 'panel-body stack' },
      ...(r ? [
        ...(r.text ? r.text.split(/\n+/).filter(Boolean).map((p) => h('p', { class: 'report-line' }, p)) : []),
        r.text ? h('details', {}, h('summary', {}, 'Numbers used'), h('ul', { class: 'facts' }, ...r.facts.map((f) => h('li', {}, f)))) : h('ul', { class: 'facts' }, ...r.facts.map((f) => h('li', {}, f))),
      ] : [h('p', { class: 'muted' }, 'The first report is written after the next daily sync.')])));
}

function insightsView() {
  const head = pageHeader('Insights', 'What works, judged at the same age');
  if (!insightData) {
    if (!insightError) void loadInsights();
    return h('div', { class: 'view' }, head, h('p', { class: insightError ? 'notice warn' : 'loading' }, insightError ?? 'Loading…'));
  }
  const p = insightData[insightPlatform];
  const yt = insightPlatform === 'youtube';
  const pick = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Platform' }, .../** @type {const} */ (['youtube', 'instagram']).map((k) =>
    h('button', { class: k === insightPlatform ? 'on' : '', 'aria-pressed': String(k === insightPlatform), onclick: () => { insightPlatform = k; writePref('insights', k); render(); } }, PLATFORM[k].label)));
  return h('div', { class: 'view' }, head, reportPanel(insightData.report), h('div', {}, pick),
    h('div', { class: 'two-col' },
      groupPanel('Worlds', p.groups.world), groupPanel('Posting time (this PC)', p.groups.time),
      groupPanel('Hooks', p.groups.hook), groupPanel('Length', p.groups.length)),
    h('p', { class: 'chart-note' }, 'These are patterns, not proof: world, hook, length and time change together. Small groups are pulled towards 1.0×.'),
    shortsTable(p.shorts, yt),
    yt ? h('p', { class: 'chart-note' }, 'Engaged = plays that went past the first frame. At 3 s = share of the opening audience still watching. Retention can pass 100% because replays count, and appears about 3 days after publishing.')
      : h('p', { class: 'chart-note' }, 'Instagram marks these two metrics as estimates. Facebook has no usable per-video views here yet, so it is not scored.'));
}

window.addEventListener('hashchange', () => { if (location.hash === '#/insights' && (insightData || insightError)) void loadInsights(); });

// ---------- Ideas ----------

/** @typedef {{ id: number, world: string | null, hook: string, note: string, source: 'me' | 'omniroute', post: { id: number, title: string, scheduled_at: string | null } | null, results: { platform: 'youtube' | 'instagram', ratio: number | null }[], rank: { score: number, reasons: string[] } }} Idea */
/** @type {{ ideas: Idea[], posts: { id: number, title: string }[], shows: string[] } | null} */
let ideaData = null;
/** @type {string | null} */
let ideaError = null;
let ideaLoading = false;
let ideaAsking = false;
/** Suggestions not kept yet. @type {{ world: string, hook: string }[]} */
let ideaSuggestions = [];
/** What you are typing, kept here because the page redraws itself. */
const ideaDraft = { world: '', hook: '', note: '' };

async function loadIdeas() {
  if (ideaLoading) return;
  ideaLoading = true;
  try {
    const res = await fetch('/api/ideas');
    if (!res.ok) throw new Error(await errorText(res));
    ideaData = await res.json();
    ideaError = null;
  } catch (err) {
    ideaError = err instanceof Error ? err.message : String(err);
  }
  ideaLoading = false;
  if (location.hash === '#/ideas') render();
}

/** Sends a change and reloads the list. @param {string} path @param {string} method @param {object} [body] */
async function changeIdea(path, method, body) {
  let ok = false;
  try {
    const res = await fetch(path, { method, body: body ? JSON.stringify(body) : null });
    ok = res.ok;
    notice = ok ? null : { text: await errorText(res), warn: true };
  } catch (err) {
    notice = { text: err instanceof Error ? err.message : String(err), warn: true };
  }
  await loadIdeas();
  return ok;
}

async function askForIdeas() {
  ideaAsking = true;
  render();
  try {
    const res = await fetch('/api/ideas/suggest', { method: 'POST' });
    if (!res.ok) throw new Error(await errorText(res));
    ideaSuggestions = await res.json();
    notice = null;
  } catch (err) {
    notice = { text: err instanceof Error ? err.message : String(err), warn: true };
  }
  ideaAsking = false;
  render();
}

/** @param {{ world: string | null, hook: string }} i */
const ideaTitle = (i) => h('strong', {}, i.world ? `${i.world}… ${i.hook}` : i.hook);

/** @param {Idea} idea @param {{ id: number, title: string }[]} posts */
function ideaItem(idea, posts) {
  const result = idea.results.map((r) => `${PLATFORM[r.platform].label} ${r.ratio === null ? 'not scored yet' : `${times(r.ratio)} your usual`}`).join(' · ');
  return h('li', {},
    h('div', { class: 'idea-main' },
      ideaTitle(idea),
      idea.note ? h('div', {}, idea.note) : null,
      h('div', { class: 'cell-note' }, idea.post ? `Post ${idea.post.id}: ${idea.post.title}. ${result || 'Not published yet'}` : idea.rank.reasons.join(' · '))),
    h('div', { class: 'idea-actions' },
      idea.post
        ? h('button', { class: 'btn quiet', onclick: () => { void changeIdea(`/api/ideas/${idea.id}`, 'POST', { post_id: null }); } }, 'Unlink')
        : h('select', { 'aria-label': `Post made from ${idea.hook}`, onchange: (/** @type {Event} */ e) => {
          if (e.target instanceof HTMLSelectElement && e.target.value) void changeIdea(`/api/ideas/${idea.id}`, 'POST', { post_id: Number(e.target.value) });
        } }, h('option', { value: '' }, 'Used in post…'), ...posts.map((p) => h('option', { value: String(p.id) }, `${p.id}: ${p.title}`))),
      h('button', { class: 'btn quiet', onclick: () => { if (window.confirm(`Delete "${idea.hook}"?`)) void changeIdea(`/api/ideas/${idea.id}`, 'DELETE'); } }, 'Delete')));
}

function ideasView() {
  const head = pageHeader('Ideas', 'What to make next, ranked by your own results');
  if (!ideaData) {
    if (!ideaError) void loadIdeas();
    return h('div', { class: 'view' }, head, h('p', { class: ideaError ? 'notice warn' : 'loading' }, ideaError ?? 'Loading…'));
  }
  const { ideas, posts, shows } = ideaData;
  const open = ideas.filter((i) => !i.post);
  const used = ideas.filter((i) => i.post);
  /** @param {'world' | 'hook' | 'note'} name @param {string} label @param {Record<string, unknown>} attrs */
  const field = (name, label, attrs) => h('label', { class: 'field' }, h('span', {}, label), h('input', { name, value: ideaDraft[name], autocomplete: 'off', ...attrs,
    oninput: (/** @type {Event} */ e) => { if (e.target instanceof HTMLInputElement) ideaDraft[name] = e.target.value; } }));
  return h('div', { class: 'view' }, head,
    ideaError ? h('p', { class: 'notice warn' }, ideaError) : null,
    h('section', { class: 'panel' },
      h('div', { class: 'panel-head' }, h('h2', {}, 'Add an idea')),
      h('form', { class: 'panel-body idea-form', onsubmit: async (/** @type {Event} */ e) => {
        e.preventDefault();
        if (await changeIdea('/api/ideas', 'POST', { ...ideaDraft })) {
          Object.assign(ideaDraft, { world: '', hook: '', note: '' });
          render();
        }
      } },
        field('world', 'Show', { list: 'idea-shows', maxlength: 60, placeholder: 'Naruto' }),
        h('datalist', { id: 'idea-shows' }, ...shows.map((w) => h('option', { value: w }))),
        field('hook', 'Hook', { required: true, maxlength: 120, placeholder: 'A 90-Year Lie' }),
        field('note', 'Note (optional)', { maxlength: 300 }),
        h('button', { class: 'btn primary', type: 'submit' }, 'Add'))),
    h('section', { class: 'panel' },
      h('div', { class: 'panel-head' }, h('h2', {}, 'Suggestions'), h('span', { class: 'hint' }, 'OmniRoute sees your show names and past hooks. Only ideas you keep are saved.'),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn', disabled: ideaAsking, onclick: () => { void askForIdeas(); } }, ideaAsking ? 'Asking… this can take minutes' : 'Suggest ideas')),
      ideaSuggestions.length ? h('ul', { class: 'idea-list' }, ...ideaSuggestions.map((x) => h('li', {},
        h('div', { class: 'idea-main' }, ideaTitle(x)),
        h('div', { class: 'idea-actions' },
          h('button', { class: 'btn', onclick: async () => {
            if (await changeIdea('/api/ideas', 'POST', { ...x, source: 'omniroute' })) {
              ideaSuggestions = ideaSuggestions.filter((o) => o !== x);
              render();
            }
          } }, 'Keep'),
          h('button', { class: 'btn quiet', onclick: () => { ideaSuggestions = ideaSuggestions.filter((o) => o !== x); render(); } }, 'Skip'))))) : null),
    h('section', { class: 'panel' },
      h('div', { class: 'panel-head' }, h('h2', {}, 'Backlog'), h('span', { class: 'hint' }, 'Best bets first')),
      open.length ? h('ol', { class: 'idea-list' }, ...open.map((i) => ideaItem(i, posts))) : h('div', { class: 'panel-body muted' }, 'No ideas yet.')),
    used.length ? h('section', { class: 'panel' },
      h('div', { class: 'panel-head' }, h('h2', {}, 'Used')),
      h('ul', { class: 'idea-list' }, ...used.map((i) => ideaItem(i, posts)))) : null,
    h('p', { class: 'chart-note' }, '1.00× is your usual at the same age. Most shows have only a few videos, so treat the order as a hint, not a prediction.'));
}

window.addEventListener('hashchange', () => { if (location.hash === '#/ideas' && (ideaData || ideaError)) void loadIdeas(); });

// ---------- Comments ----------

/** @typedef {{ platform: 'youtube' | 'instagram' | 'facebook', id: string, parent_id: string | null, post_title: string | null, author: string | null, text: string, created_at: string, url: string | null, mine: number, seen: number }} CommentRow */
/** @type {{ comments: CommentRow[], errors: { platform: 'youtube' | 'instagram' | 'facebook', error: string }[] } | null} */
let commentData = null;
/** @type {string | null} */
let commentError = null;
let commentBusy = false;

/** @param {boolean} [check] ask the platforms now instead of showing what is stored */
async function loadComments(check = false) {
  if (commentBusy) return;
  commentBusy = true;
  if (check) render();
  try {
    const res = await (check ? fetch('/api/comments/check', { method: 'POST' }) : fetch('/api/comments'));
    if (!res.ok) throw new Error(await errorText(res));
    commentData = await res.json();
    commentError = null;
  } catch (err) {
    commentError = err instanceof Error ? err.message : String(err);
  }
  commentBusy = false;
  if (location.hash === '#/comments') render();
}

async function markCommentsRead() {
  const keys = (commentData?.comments ?? []).filter((c) => !c.seen).map((c) => `${c.platform}:${c.id}`);
  const res = await fetch('/api/comments/seen', { method: 'POST', body: JSON.stringify({ keys }) });
  if (!res.ok) notice = { text: await errorText(res), warn: true };
  await loadComments();
  await load();
}

/** @param {CommentRow} c */
function commentItem(c) {
  const label = PLATFORM[c.platform].label;
  const who = c.mine ? 'You' : c.author ?? `${label} user`;
  return h('li', { class: c.seen ? '' : 'unseen' },
    h('span', { class: `dot s-${PLATFORM[c.platform].cls}`, 'aria-hidden': 'true' }),
    h('div', { class: 'comment-main' },
      h('div', {}, h('strong', {}, who), h('span', { class: 'cell-note' }, ` ${c.parent_id ? 'replied' : 'commented'} on ${label} · ${new Date(c.created_at).toLocaleString()}${c.seen ? '' : ' · New'}`)),
      h('div', { class: 'comment-text' }, c.text),
      c.post_title ? h('div', { class: 'cell-note' }, c.post_title) : null),
    c.url && !c.mine ? h('a', { class: 'btn', href: c.url, target: '_blank', rel: 'noopener' }, `Reply on ${label} ↗`) : null);
}

function commentsView() {
  const head = pageHeader('Comments', 'New comments on your videos · checked every hour');
  if (!commentData) {
    if (!commentError) void loadComments();
    return h('div', { class: 'view' }, head, h('p', { class: commentError ? 'notice warn' : 'loading' }, commentError ?? 'Loading…'));
  }
  const { comments, errors } = commentData;
  return h('div', { class: 'view' }, head,
    commentError ? h('p', { class: 'notice warn' }, commentError) : null,
    ...errors.map((e) => h('div', { class: 'notice warn' }, `${PLATFORM[e.platform].label}: ${e.error}`)),
    h('section', { class: 'panel' },
      h('div', { class: 'panel-head' }, h('h2', {}, 'Inbox'), h('span', { class: 'hint' }, 'Newest first. Replies open on the platform.'),
        h('div', { class: 'spacer' }),
        comments.some((c) => !c.seen) ? h('button', { class: 'btn quiet', onclick: () => { void markCommentsRead(); } }, 'Mark all read') : null,
        h('button', { class: 'btn', disabled: commentBusy, onclick: () => { void loadComments(true); } }, commentBusy ? 'Checking…' : 'Check now')),
      comments.length ? h('ul', { class: 'comment-list' }, ...comments.map(commentItem)) : h('div', { class: 'panel-body muted' }, 'No comments yet.')));
}

window.addEventListener('hashchange', () => { if (location.hash === '#/comments' && (commentData || commentError)) void loadComments(); });

// ---------- charts (hand-rolled SVG; no chart library) ----------

/** Round up to 1, 2, 2.5 or 5 × 10^n. @param {number} v */
function niceStep(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const f = v / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}

/** Axis domain snapped to a nice step, always including 0. @param {number} lo @param {number} hi */
function niceScale(lo, hi) {
  const step = Math.max(1, niceStep((Math.max(hi, 0) - Math.min(lo, 0)) / 4));
  return { min: Math.floor(Math.min(lo, 0) / step) * step, max: Math.max(step, Math.ceil(hi / step) * step), step };
}

/** @param {number[]} values @param {string} [cls] platform color class; default is the series-1 color */
function sparkline(values, cls) {
  const svg = s('svg', { class: 'spark', viewBox: '0 0 100 32', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  if (values.length < 2) return svg;
  // Fit to the data's own range so a slowly growing count still shows its shape.
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * 100},${30 - ((v - min) / span) * 28}`);
  svg.append(s('path', { class: cls ? `line s-${cls}` : 'line', d: `M${pts.join('L')}` }));
  return svg;
}

const CHART_H = 220;
const M = { t: 12, r: 12, b: 28, l: 44 };

/**
 * Responsive chart shell: redraws at the container's width and owns a tooltip.
 * @param {string} label accessible name
 * @param {(width: number, tip: HTMLElement) => SVGElement} draw
 */
function chartShell(label, draw) {
  const tip = h('div', { class: 'tooltip', hidden: true });
  const wrap = h('div', { class: 'chart', role: 'img', 'aria-label': label }, tip);
  let lastWidth = 0;
  new ResizeObserver((entries) => {
    const width = Math.floor(entries[0]?.contentRect.width ?? 0);
    if (width < 50 || width === lastWidth) return;
    lastWidth = width;
    wrap.querySelector('svg')?.remove();
    wrap.prepend(draw(width, tip));
  }).observe(wrap);
  return wrap;
}

/** @param {HTMLElement} tip @param {number} x @param {number} width @param {string[]} lines */
function showTip(tip, x, width, lines) {
  tip.replaceChildren(...lines.flatMap((l, i) => (i ? [h('br'), l] : [l])));
  tip.hidden = false;
  const w = tip.offsetWidth;
  tip.style.left = `${Math.min(Math.max(0, x - w / 2), width - w)}px`;
  tip.style.transform = 'translateY(-110%)';
}

/** @param {number} width @param {{ min: number, max: number, step: number }} scale @param {(v: number) => number} y */
function yGrid(width, { min, max, step }, y) {
  const g = s('g');
  for (let v = min; v <= max + step / 2; v += step) {
    g.append(
      s('line', { class: Math.abs(v) < step / 2 && min < 0 ? 'zero' : 'gridline', x1: M.l, x2: width - M.r, y1: y(v), y2: y(v) }),
      s('text', { class: 'axis-label', x: M.l - 8, y: y(v) + 4, 'text-anchor': 'end' }, document.createTextNode(step >= 1000 ? compact(v) : fmt(v))),
    );
  }
  return g;
}

/** @param {string[]} days @param {(i: number) => number} x */
function xLabels(days, x) {
  const g = s('g');
  const n = days.length;
  const idx = n > 2 ? [0, Math.floor((n - 1) / 2), n - 1] : [...days.keys()];
  for (const i of idx) {
    const day = days[i];
    if (!day) continue;
    const anchor = i === 0 && n > 1 ? 'start' : i === n - 1 && n > 1 ? 'end' : 'middle';
    g.append(s('text', { class: 'axis-label', x: x(i), y: CHART_H - 8, 'text-anchor': anchor }, document.createTextNode(shortDate(day))));
  }
  return g;
}

/**
 * Single-series line chart. Days after `finalThrough` are drawn dashed (still being finalized); null = all final.
 * `fromZero: false` fits the axis to the data, for levels like follower count where change is what matters.
 * @param {{ day: string, value: number }[]} daily @param {string | null} finalThrough @param {string} label @param {string} unit
 * @param {boolean} [fromZero]
 */
function lineChart(daily, finalThrough, label, unit, fromZero = true) {
  if (daily.length === 0) return h('p', { class: 'muted' }, 'No data yet.');
  return chartShell(label, (width, tip) => {
    const n = daily.length;
    const iw = width - M.l - M.r;
    const ih = CHART_H - M.t - M.b;
    const values = daily.map((d) => d.value);
    const lo = Math.min(...values);
    const hi = Math.max(...values);
    const fitStep = Math.max(1, niceStep((hi - lo) / 4));
    const scale = fromZero
      ? niceScale(0, hi)
      : { min: Math.floor(lo / fitStep) * fitStep, max: Math.max(Math.ceil(hi / fitStep) * fitStep, Math.floor(lo / fitStep) * fitStep + fitStep), step: fitStep };
    /** @param {number} i */
    const x = (i) => M.l + (n === 1 ? iw / 2 : (i / (n - 1)) * iw);
    /** @param {number} v */
    const y = (v) => M.t + ih - ((v - scale.min) / (scale.max - scale.min)) * ih;

    const split = finalThrough === null ? n - 1 : daily.findLastIndex((d) => d.day <= finalThrough);
    /** @param {number} from @param {number} to */
    const path = (from, to) => daily.slice(from, to + 1).map((d, k) => `${k ? 'L' : 'M'}${x(from + k)},${y(d.value)}`).join('');

    const svg = s('svg', { width, height: CHART_H, viewBox: `0 0 ${width} ${CHART_H}` },
      yGrid(width, scale, y),
      xLabels(daily.map((d) => d.day), x),
    );
    if (split >= 0) {
      svg.append(s('path', { class: 'area', d: `${path(0, split)}L${x(split)},${y(scale.min)}L${x(0)},${y(scale.min)}Z` }));
      svg.append(s('path', { class: 'line', d: path(0, split) }));
    }
    if (split < n - 1) svg.append(s('path', { class: 'line partial', d: path(Math.max(0, split), n - 1) }));

    const guide = s('line', { class: 'guide', y1: M.t, y2: M.t + ih, visibility: 'hidden' });
    const dot = s('circle', { class: 'dot', r: 4, visibility: 'hidden' });
    const hit = s('rect', { class: 'hit', x: M.l, y: M.t, width: iw, height: ih });
    svg.append(guide, dot, hit);

    hit.addEventListener('pointermove', (e) => {
      if (!(e instanceof PointerEvent)) return;
      const px = e.clientX - svg.getBoundingClientRect().left;
      const i = Math.min(n - 1, Math.max(0, Math.round(((px - M.l) / iw) * (n - 1))));
      const d = daily[i];
      if (!d) return;
      guide.setAttribute('x1', String(x(i)));
      guide.setAttribute('x2', String(x(i)));
      dot.setAttribute('cx', String(x(i)));
      dot.setAttribute('cy', String(y(d.value)));
      guide.setAttribute('visibility', 'visible');
      dot.setAttribute('visibility', 'visible');
      const partial = finalThrough !== null && d.day > finalThrough;
      showTip(tip, x(i), width, [shortDate(d.day), `${fmt(d.value)} ${unit}${partial ? ' (still updating)' : ''}`]);
      tip.style.top = `${y(d.value) - 8}px`;
    });
    hit.addEventListener('pointerleave', () => {
      guide.setAttribute('visibility', 'hidden');
      dot.setAttribute('visibility', 'hidden');
      tip.hidden = true;
    });
    return svg;
  });
}

/** @param {Daily[]} daily */
function subsChart(daily) {
  if (daily.length === 0) return h('p', { class: 'muted' }, 'No data yet.');
  return chartShell('Subscribers gained and lost per day, last 90 days', (width, tip) => {
    const n = daily.length;
    const iw = width - M.l - M.r;
    const ih = CHART_H - M.t - M.b;
    const scale = niceScale(-Math.max(1, ...daily.map((d) => d.subs_lost)), Math.max(1, ...daily.map((d) => d.subs_gained)));
    const top = scale.max;
    const bottom = scale.min;
    const band = iw / n;
    const bw = Math.max(1, band - 2); // 2px surface gap between bars
    /** @param {number} i */
    const x = (i) => M.l + i * band;
    /** @param {number} v */
    const y = (v) => M.t + ((top - v) / (top - bottom)) * ih;
    const rx = Math.min(2, bw / 2);

    const svg = s('svg', { width, height: CHART_H, viewBox: `0 0 ${width} ${CHART_H}` },
      yGrid(width, scale, y),
      xLabels(daily.map((d) => d.day), (i) => x(i) + band / 2),
    );
    daily.forEach((d, i) => {
      if (d.subs_gained) svg.append(s('rect', { class: 'bar-pos', x: x(i) + 1, y: y(d.subs_gained), width: bw, height: y(0) - y(d.subs_gained), rx }));
      if (d.subs_lost) svg.append(s('rect', { class: 'bar-neg', x: x(i) + 1, y: y(0), width: bw, height: y(-d.subs_lost) - y(0), rx }));
    });
    const hit = s('rect', { class: 'hit', x: M.l, y: M.t, width: iw, height: ih });
    svg.append(hit);
    hit.addEventListener('pointermove', (e) => {
      if (!(e instanceof PointerEvent)) return;
      const px = e.clientX - svg.getBoundingClientRect().left;
      const i = Math.min(n - 1, Math.max(0, Math.floor((px - M.l) / band)));
      const d = daily[i];
      if (!d) return;
      showTip(tip, x(i) + band / 2, width, [shortDate(d.day), `+${fmt(d.subs_gained)} gained · −${fmt(d.subs_lost)} lost`, `net ${signed(d.subs_gained - d.subs_lost)}`]);
      tip.style.top = `${M.t + 8}px`;
      tip.style.transform = 'none';
    });
    hit.addEventListener('pointerleave', () => { tip.hidden = true; });
    return svg;
  });
}

// ---------- shell ----------

/** Posts that are missing, late or failed. @param {Problem[]} problems */
function problemBanner(problems) {
  if (problems.length === 0) return null;
  return h('section', { class: 'notice warn problems', role: 'alert' },
    h('strong', {}, problems.length === 1 ? '1 post needs attention' : `${problems.length} posts need attention`),
    ...problems.slice(0, 5).map((p) => h('div', { class: 'problem' },
      h('span', {}, `${PLATFORM[p.platform].label}, post ${p.post_id}: ${p.title}. ${p.problem}`),
      h('button', { class: 'btn quiet', onclick: async () => {
        const res = await fetch(`/api/post-targets/${p.target_id}/dismiss`, { method: 'POST' });
        if (!res.ok) notice = { text: await errorText(res), warn: true };
        await load();
      } }, 'Dismiss'))),
    problems.length > 5 ? h('div', {}, `And ${problems.length - 5} more.`) : null,
    location.hash === '#/post' ? null : h('a', { href: '#/post' }, 'Open Post'));
}

function render() {
  if (!app) return;
  if (!data) {
    app.replaceChildren(header(), h('main', { class: 'wrap' },
      notice ? h('div', { class: `notice ${notice.warn ? 'warn' : ''}` }, notice.text) : h('p', { class: 'loading' }, 'Loading…'),
      location.hash === '#/add' ? addAccount() : null));
    return;
  }
  const d = data;
  const hash = location.hash;
  const ytRoute = /^#\/c\/(.+)$/.exec(hash)?.[1];
  const igRoute = /^#\/ig\/(.+)$/.exec(hash)?.[1];
  const fbRoute = /^#\/fb\/(.+)$/.exec(hash)?.[1];
  const ttRoute = /^#\/tt\/(.+)$/.exec(hash)?.[1];
  const channel = ytRoute ? d.channels.find((c) => c.id === decodeURIComponent(ytRoute)) : undefined;
  const ig = igRoute ? d.instagram.find((a) => a.id === decodeURIComponent(igRoute)) : undefined;
  const fb = fbRoute ? d.facebook.find((p) => p.id === decodeURIComponent(fbRoute)) : undefined;
  const tt = ttRoute ? d.tiktok.find((a) => a.id === decodeURIComponent(ttRoute)) : undefined;
  const u = unify(d);

  /** @returns {HTMLElement} */
  const view = () => {
    if (hash === '#/add') return h('div', { class: 'view' }, pageHeader('Add account', 'Connect YouTube, Instagram, Facebook or TikTok'), addAccount());
    if (u.length === 0) return emptyState();
    if (channel) return detail(channel, d.final_through);
    if (ig) return igDetail(ig, d.ig_final_through);
    if (fb) return fbDetail(fb, d.fb_final_through);
    if (tt) return ttDetail(tt);
    if (hash === '#/post') return postView();
    if (hash === '#/insights') return insightsView();
    if (hash === '#/ideas') return ideasView();
    if (hash === '#/comments') return commentsView();
    if (hash === '#/monitor') return monitorView(u);
    if (hash === '#/calendar') return calendarView(u);
    if (hash === '#/accounts') return h('div', { class: 'view' }, pageHeader('Accounts'), overview(d));
    return analyticsView(u);
  };

  // A redraw replaces the form you may be typing in, so put the cursor back.
  const typing = document.activeElement;
  if (typing instanceof HTMLInputElement && typing.closest('.idea-form')) {
    const { name, selectionStart, selectionEnd } = typing;
    queueMicrotask(() => {
      const again = document.querySelector(`.idea-form input[name="${name}"]`);
      if (!(again instanceof HTMLInputElement)) return;
      again.focus();
      again.setSelectionRange(selectionStart, selectionEnd);
    });
  }
  app.replaceChildren(
    h('div', { class: 'shell' },
      sidebar(u),
      h('main', { class: 'content' },
        problemBanner(d.problems ?? []),
        notice ? h('div', { class: `notice ${notice.warn ? 'warn' : ''}` }, notice.text) : null,
        view(),
      ),
    ),
  );
}

// Monitor keeps itself current: reload the dashboard data every 5 minutes while the tab is visible.
window.setInterval(() => { if (!document.hidden && data && !syncing) void load(); if (!document.hidden && location.hash === '#/comments') void loadComments(); }, 5 * 60_000);

// One-time messages from the OAuth redirect.
const params = new URLSearchParams(location.search);
if (params.has('connected')) notice = { text: 'Channel connected. The first sync is running now.', warn: false };
const oauthError = params.get('error');
if (oauthError) notice = { text: oauthError, warn: true };
if (params.size) history.replaceState(null, '', `/${location.hash}`);

window.addEventListener('hashchange', render);
if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('/sw.js').catch(() => { /* offline support is optional */ });
}
load();
