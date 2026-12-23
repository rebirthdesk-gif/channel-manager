# Channel Manager: setup

A local dashboard for your YouTube channels. It keeps daily history, charts views, watch time and subscribers, tracks recent uploads, and flags unusual days. It runs on your PC and reads data straight from Google's free APIs, so no third-party service or credits are involved.

**Supported:** YouTube, Instagram professional accounts, Facebook Pages and TikTok.

## What you need

- Node.js 24 or newer (`node -v`)
- A Google account that owns (or manages) the channel
- About 10 minutes for the one-time Google Cloud setup below

## 1. Create Google API credentials (one time)

1. Open <https://console.cloud.google.com/> and create a project (any name, e.g. "Channel Manager").
2. **Enable the two APIs.** Go to *APIs & Services → Library* and enable both:
   - **YouTube Data API v3**
   - **YouTube Analytics API**
3. **Set up the consent screen.** Go to *Google Auth Platform* (or *APIs & Services → OAuth consent screen*):
   - App name: `Channel Manager`. Support and developer email: your own.
   - Audience / user type: **External**.
   - Data access / scopes: you can skip this step. The app requests its scopes at sign-in.
4. **Publish the app** (*Audience → Publish app → In production*).
   This matters: while an app is in **Testing**, Google expires its refresh tokens after **7 days**, and you'd have to reconnect every week.
   Because the app isn't verified, Google shows an *"unverified app"* warning when you sign in. That's expected for a personal tool: click **Advanced → Go to Channel Manager**. You're the only user, and the access is read-only.
5. **Create the OAuth client.** Go to *Clients* (or *Credentials*) → *Create client* → **Web application**:
   - Authorized redirect URI: `http://localhost:8787/oauth/callback`
   - Click Create, then copy the **Client ID** and **Client secret**.

## 2. Configure and start

```powershell
Copy-Item .env.example .env
```

Open `.env` and paste the two values into `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Then:

```powershell
npm start
```

Open <http://localhost:8787> and click **Connect with Google**. If the channel is a Brand Account, pick it on Google's account chooser. To add more channels, click **+ Add channel** and sign in again for each one.

The first sync pulls the last 120 days of Analytics data, so your charts are filled in right away.

## 3. Add Instagram (optional)

This uses Meta's **Instagram API with Instagram Login**. It doesn't need a Facebook Page, and nothing goes in `.env`: you paste one token into the app.

1. **Make the account professional.** In the Instagram app: *Settings → Account type and tools → Switch to professional account*, then pick **Creator** or **Business**. Personal accounts have no insights API.
2. **Create a Meta app.** Go to <https://developers.facebook.com/apps> → **Create app**. Choose the use case **Manage messaging & content on Instagram** and the app type **Business**.
3. **Add permissions, a portfolio and your account.** In the app, open *Use cases → Instagram API*:
   - *Permissions and features*: add `instagram_business_basic` and `instagram_business_manage_insights`.
   - *API setup with Unified login* (newer apps no longer get "Instagram login"): if Meta asks for one, connect a business portfolio.
   - *App roles → Roles → Add people → Instagram Tester*: enter your Instagram username. Then accept the invite in Instagram (*Settings → Website permissions → Apps and websites → Tester invites*).
   - Back on *API setup with Unified login → 2. Generate access tokens*: your account is listed with its **account ID** (a number like `1784…`). Click **Generate token** and copy it.
4. **Paste it into the app.** In Channel Manager, click **+ Add account → Connect Instagram** and paste the token.
   - A token starting with `IGAA` is enough on its own.
   - A token starting with `EAA` is the Facebook-style kind that Unified-login apps give. Also enter the **account ID** shown next to your username on that Meta page.

   Click **Connect Instagram**. The first sync pulls the last 30 days, which takes about a minute.

You don't need App Review: Meta gives *Standard Access* for accounts you own and have added to your app. The app can stay in development mode.

**About the token:**
- `IGAA…` tokens are valid for 60 days. Channel Manager refreshes them once a day while it runs, so they don't expire unless the PC is off for more than 60 days.
- `EAA…` tokens can't be refreshed by the app. Meta issues them long-lived or non-expiring.

If a token stops working, generate a new one and paste it again; your stored history is kept.

**What Instagram provides:**

| What | Notes |
|---|---|
| Views, reach, accounts engaged, interactions, likes, comments, shares, saves, profile link taps, per day | Meta keeps account insights for 90 days and can take up to 48h to finalize a day. The app re-checks the last 3 days on every sync and draws them dashed. |
| Followers, following, post count | Snapshotted daily. Instagram doesn't share follower history, so the follower chart starts on the day you connect. |
| Latest 25 posts | Likes, comments, views (Reels and videos), reach, saves and shares. |
| Alerts | The same rules as YouTube, applied to views (or reach when Meta doesn't provide views) and to daily follower losses. |

Some metrics Meta labels "in development" (`views`, `comments`). If your account doesn't get one, the app skips it and shows "—".

## 4. Add Facebook Pages (optional)

Only **Pages** have an analytics API. Personal profiles can't be tracked by any app. This uses the same Meta app as Instagram. Because you have a role on that app (admin), the Page permissions work for your own Pages without Business Verification.

1. **Add the permissions to your Meta app.** Under *Use cases → Instagram API → Permissions and features*, click **Add** next to `pages_show_list` and `pages_read_engagement`. Then add `read_insights`: if it isn't in that list, use *Dashboard → Add use cases → "Manage everything on your Page"* and add it there.
   - Leave publishing, messaging and ads permissions alone.
   - If Meta opens a "business details" or verification form, close it; you don't need it for your own Page.
2. **Generate a user token** in Graph API Explorer: <https://developers.facebook.com/tools/explorer/>
   - **Meta App:** Channel Manager. **User or Page:** *User Token*.
   - **Permissions:** `pages_show_list`, `pages_read_engagement`, `read_insights`. Add `instagram_basic` and `instagram_manage_insights` too if your Instagram is linked to the Page; that also unlocks Instagram views and reach.
   - Click **Generate Access Token** and allow access. When Facebook asks which Pages (and Instagram accounts) to share, select yours.
3. **Make it long-lived.** Click the **ⓘ** next to the token → **Open in Access Token Tool** → **Extend Access Token**, then copy the new token. A short-lived token would stop working within hours.
4. **Paste it into the app:** **+ Add account → Connect Facebook**. Every Page the token manages is added, each with its own Page token, which doesn't expire. If a Page has your Instagram linked, Channel Manager switches that Instagram account to the Page connection automatically.

**What Facebook provides:** daily views, engagements, new follows and unfollows (whichever your Page supports, since Meta retired several Page metrics in 2025–2026), followers and likes snapshotted daily, and the latest 25 posts with reactions, comments and shares. Alerts use views spikes and drops and net follower loss.

## 5. Add TikTok (optional)

This uses TikTok's **Login Kit for Desktop**, which allows a `localhost` redirect, so you get a normal "Continue with TikTok" sign-in. In **Sandbox** mode it works for up to 10 of your own accounts without App Review.

1. **Create a developer app.** Go to <https://developers.tiktok.com/> → log in → **Manage apps** → **Connect an app**. Fill in the basics: name `Channel Manager`, icon, category, description.
2. **Add Login Kit** and select the **Desktop** platform. Then:
   - **Scopes:** `user.info.basic`, `user.info.profile`, `user.info.stats` and `video.list`.
   - **Redirect URI** (Desktop), exactly as written, including the trailing slash: `http://localhost:8787/tiktok/callback/`
3. **Create a Sandbox** for the app and add your TikTok account as a **Target user**.
4. **Copy the Client key and Client secret.** Use the Sandbox's own values if it shows separate ones. Add them to `.env`:
   ```
   TIKTOK_CLIENT_KEY=...
   TIKTOK_CLIENT_SECRET=...
   ```
5. **Restart** with `npm start`, then click **+ Add account → Connect with TikTok** and approve.

**What TikTok provides:** followers, following, total likes and video count, recorded daily, and your latest 40 public videos with views, likes, comments and shares. TikTok has **no daily insights API**, so *views gained per day* and follower changes are worked out from consecutive daily snapshots. They appear after the second daily sync, and alerts after about two weeks of history.

Tokens: access tokens last 2 hours and refresh tokens 180 days. Channel Manager refreshes automatically and stores TikTok's rotated refresh token each time.

## 6. Posting videos (optional)

Channel Manager can upload a local `.mp4`/`.mov` to your channels from the **Post** tab. Claude can do it too, through the `channel-manager-post` skill in `.claude/skills/`. Every post starts as a **draft**: nothing uploads until you click **Approve & publish** (or tell Claude to approve it). Scheduled posts go out from your PC, so it must be running.

Each platform needs one extra permission, and then you reconnect that account once. Your analytics connection and history are kept.

| Platform | Add this | Then reconnect | Limits to know |
|---|---|---|---|
| YouTube | Nothing in Google Cloud (the app now asks for `youtube.upload`) | **+ Add account → Connect with Google**, same channel | 100 uploads/day per project. Public uploads work without an audit (Google lifted the private-only rule on Nov 2, 2026) |
| Instagram | Meta app → Use cases → Instagram API → Permissions: add **`instagram_content_publish`** | Generate a new Graph API Explorer token including it, then **Connect Facebook** (Instagram uses the Page connection) | Reels 3 s–15 min, ≤ 300 MB, ~50 posts/day |
| Facebook | Meta app → Pages use case → Permissions: add **`pages_manage_posts`** | Same new token as above, **Connect Facebook** | Reels ≤ 90 s (30/day); longer videos post as Page videos |
| TikTok | TikTok app → **Add products → Content Posting API**, scope **`video.publish`** | **+ Add account → Connect with TikTok** | Until TikTok audits your app, posts are **"Only me"** (`SELF_ONLY`); Sandbox has no public posting |

The full token permission list for Graph API Explorer: `pages_show_list`, `pages_read_engagement`, `pages_read_user_content`, `pages_manage_posts`, `read_insights`, `instagram_basic`, `instagram_manage_insights`, `instagram_content_publish`.

## Comments (optional)

The Comments page reads new comments every hour. Instagram and Facebook need nothing new. YouTube needs one more permission, so channels connected before 23 Dec 2026 must reconnect: **+ Add account → Connect with Google**, pick the same channel and allow every item. Google has no read-only permission for comments; the one it asks for (`youtube.force-ssl`) also covers managing videos, but this app only reads comments with it. Scheduled posts are not affected.

Instagram hides commenters' names unless your token also has `instagram_manage_comments`.

## 7. Install it as an app (optional)

In Chrome or Edge, with the dashboard open, click the install icon in the address bar (or *⋮ → Install Channel Manager*). It then opens in its own window like a normal app.

## How it works

| What | How often | Notes |
|---|---|---|
| Subscribers, total views, video count | Once a day (and on **Sync now**) | Public counters. Daily history starts the day you connect. |
| Views, watch time, avg duration, subs gained/lost, likes, comments, shares | Once a day | From YouTube Analytics. YouTube keeps revising the last ~3 days, so the chart draws them dashed. |
| Recent uploads (latest 50) | Once a day | "Gained" is views added over the last 7 days of tracking. |
| Alerts | After each sync | A day is flagged when views are ≥2× and 3 standard deviations above the 28-day average, or ≤50% of it, or when you lose more subscribers than you gain. Days under 50 views/day average are skipped as noise. |

- **The PC has to be running for daily snapshots.** If it was off, the next start catches up. The Analytics history refills itself, but subscriber and upload counters for the missed days aren't recorded.
- Everything is stored in `data/channels.db` (SQLite). That file contains your Google refresh tokens, so don't share it. It's git-ignored.
- The server listens on `127.0.0.1` only, so other devices on your network can't reach it.
- API usage is a few requests per channel per day, far below YouTube's free 10,000-unit daily quota.

## Troubleshooting

- **"Missing GOOGLE_CLIENT_ID"**: `.env` doesn't exist or is empty. Redo step 2.
- **`redirect_uri_mismatch`** when signing in: the redirect URI in Google Cloud must be exactly `http://localhost:8787/oauth/callback`. If you change `PORT` or `BASE_URL`, update it there too.
- **"Access was revoked or expired. Reconnect this channel."**: click **+ Add channel** and sign in to that channel again. If this happens weekly, the app is still in *Testing* (step 1.4).
- **"Google did not return a refresh token"**: remove Channel Manager at <https://myaccount.google.com/permissions>, then connect again.
- **"Instagram token expired or was revoked"**: generate a new token in the Meta app (*Instagram → API setup with Instagram login → Generate token*) and paste it under **+ Add account**.
- **Instagram connects but metrics stay "—"**: check that the token's permissions include `instagram_business_manage_insights`, and that the account is Business or Creator.

## Development

```powershell
npm test
```

`npm run check` runs the TypeScript type checker (strict, covering `server/`, `test/` and `public/app.js` via JSDoc).

There are no runtime dependencies: Node 24 runs the TypeScript in `server/` directly and has SQLite built in.
