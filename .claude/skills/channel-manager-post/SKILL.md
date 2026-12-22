---
name: channel-manager-post
description: Post a video to the user's YouTube, Instagram, Facebook Page or TikTok through their local Channel Manager app (http://localhost:8787). Use when the user asks Claude to upload, post, publish or schedule a video to their channels. Creates a draft, shows it to the user, and approves it only after the user explicitly says to publish.
---

# Posting through Channel Manager

Channel Manager runs on this PC at `http://localhost:8787` (start it with `npm start` in the project folder if `curl` cannot connect). It holds the user's platform tokens; Claude never handles tokens directly.

**Publishing is public and hard to undo.** Create drafts freely, but approve one only after the user, in this conversation, explicitly confirms the exact post (video, title, caption, accounts, privacy, schedule). A request phrased as "prepare" or "draft" is not approval.

Every POST/DELETE must send `-H "Origin: http://localhost:8787"` (the server blocks cross-site writes).

## 1. See where you can post

```bash
curl -s http://localhost:8787/api/post-targets
```

Returns `[{ platform, account_id, name, privacy: [allowed values] }]`. Use these exact `account_id` and `privacy` values.

Platform notes:
- **youtube:** `private` | `unlisted` | `public`. Suggest `private` or `unlisted` first so the user can check it.
- **instagram:** `public` only (Reels, 3 s–15 min, ≤ 300 MB, max ~50 posts/day).
- **facebook:** `public` | `draft`. Videos ≤ 90 s go up as Reels, longer ones as Page videos.
- **tiktok:** privacy is **required, with no default**. Use **`DRAFT`** unless the user says otherwise: it sends the video to their TikTok inbox as a draft, and they finish and publish it in the TikTok app (any visibility). Direct Post values (`SELF_ONLY` etc.) fail with `unaudited_client_can_only_post_to_private_accounts` until the TikTok app is audited, unless the account is private. TikTok allows about 5 pending drafts per 24 h. TikTok requires the user to agree to its Music Usage Confirmation (https://www.tiktok.com/legal/page/global/music-usage-confirmation/en); mention this when posting to TikTok.

## 2. Create a draft

```bash
curl -s -X POST http://localhost:8787/api/posts \
  -H "Origin: http://localhost:8787" -H "Content-Type: application/json" \
  -d '{
    "video_path": "C:\\Users\\<user>\\Videos\\clip.mp4",
    "title": "Max 100 characters",
    "description": "Caption / description (max 5000)",
    "tags": ["gaming", "clutch"],
    "scheduled_at": null,
    "targets": [
      { "platform": "youtube", "account_id": "UC...", "privacy": "unlisted" }
    ]
  }'
```

- `video_path`: absolute path to a `.mp4` or `.mov` file on this PC.
- `scheduled_at`: a future ISO date-time, or `null` to publish right after approval. Scheduling is done by Channel Manager, so the PC must be on.
- The response is `{ "id": <post id> }`, or `{ "error": "..." }` explaining what to fix.

## 3. Show the draft and ask

Read it back with `curl -s http://localhost:8787/api/posts`: it includes duration, resolution and size from ffprobe, and `warnings` (missing or changed file, the same video or title already posted, less than an hour from another post). Tell the user about every warning. Summarize it for the user and ask them to confirm. They can also review it in the app's **Post** tab.

## 4. Publish only after the user's explicit yes

```bash
curl -s -X POST http://localhost:8787/api/posts/<id>/approve -H "Origin: http://localhost:8787"
```

A `409` with "Not approved" means the file is missing or this video is already queued or live on that account. Fix that first: when replacing a video, remove the old one on the platform. Send `-H "Content-Type: application/json" -d '{"force":true}'` only if the user explicitly wants the duplicate.

The background worker uploads each target in turn (it checks every 15 s). Poll `GET /api/posts` until every target is `published` (with a `url`) or `failed` (with an `error`), and report the links.

## Other actions

- Retry failed targets: `POST /api/posts/<id>/retry`
- Delete a draft that hasn't been approved: `DELETE /api/posts/<id>`. Approved posts cannot be deleted here; remove published videos on the platform itself.

## Common errors

- "upload permission missing" / `scope_not_authorized`: the user must reconnect that account so it grants the posting permission (see the project's docs/SETUP.md, "Posting" section).
- TikTok "won't accept privacy": the app isn't audited yet, so use `SELF_ONLY`.
