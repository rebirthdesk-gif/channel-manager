# Channel Manager

Channel Manager is free, self-hosted software for creators. You run it on your own Windows, Mac or Linux PC to see stats for your YouTube, Instagram, Facebook Page and TikTok accounts, and to post videos you have approved to those accounts. It uses each platform's free official API.

## Features

- Analytics per platform:
  - YouTube: daily views, watch time, subscribers, recent uploads, and alerts for unusual days.
  - Instagram (professional accounts): daily reach, views and interactions, followers, and your latest posts.
  - Facebook Pages: daily views, engagements, follows, and your latest posts.
  - TikTok: followers, likes and video count, plus views, likes, comments and shares for your latest videos.
- Insights: each Short scored against your others at the same age, what the good ones share, YouTube retention curves, Instagram skip rates, and a weekly report. The report can be written by a local script (`OMNIROUTE_ASK` in `.env`); without one it lists the numbers.
- Ideas: a backlog of video ideas ranked by how each show and hook type did for you, with suggestions from the same local script and results once an idea is posted.
- Comments: new comments from YouTube, Instagram and Facebook in one read-only inbox, with links to reply.
- Posting: every post starts as a draft and nothing uploads until you approve it. Missing files and duplicate videos are stopped first.
- Scheduled posts, sent from your PC while it is running.

## Requirements

- Node.js 24 or newer
- Optional: FFmpeg/ffprobe, used for video length checks

## Quick start

1. Download the project: on GitHub choose Code, then Download ZIP, or run `git clone https://github.com/rebirthdesk-gif/channel-manager.git`.
2. In the project folder, run `npm start`.
3. Open http://localhost:8787.
4. Follow [docs/SETUP.md](docs/SETUP.md) to create your API keys, copy `.env.example` to `.env`, and connect your accounts.

## Privacy

Channel Manager runs on your PC. Your data stays on your computer, and there are no accounts with us.

## Links

- Website: https://rebirthdesk-gif.github.io/channel-manager/
- Privacy policy: https://rebirthdesk-gif.github.io/channel-manager/privacy-policy.html
- Terms of service: https://rebirthdesk-gif.github.io/channel-manager/terms-of-service.html
- License: [MIT](LICENSE)
