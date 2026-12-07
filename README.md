# webStream

Shows a YouTube channel's live stream to an invited audience who sign in with an 8-digit ID. Admins manage people and the stream. Design: [docs/DESIGN.md](docs/DESIGN.md).

## 1. Get a YouTube API key (free)

In [Google Cloud Console](https://console.cloud.google.com/): create a project, enable **YouTube Data API v3**, then create an API key under Credentials. Restrict the key to that API.

## 2. Run locally

Needs Node.js 22.12 or newer.

```
npm install
```

```
cp .dev.vars.example .dev.vars
```

Edit `.dev.vars`: set `ADMIN_ID` to your own random 8 digits (the example value is public) and `YOUTUBE_API_KEY` to your key.

```
npm run db:local
```

```
npm run dev
```

Open http://localhost:8787. Other devices on your network need HTTPS, so use the hosted version for phones and TVs.

## 3. Host free on Cloudflare

```
npx wrangler login
```

```
npx wrangler d1 create webstream
```

Paste the printed `database_id` into `wrangler.jsonc` in place of `"local"`.

```
npx wrangler d1 execute webstream --remote --file=schema.sql
```

```
npx wrangler secret put ADMIN_ID
```

```
npx wrangler secret put YOUTUBE_API_KEY
```

```
npx wrangler deploy
```

## 4. First use

1. Sign in with your `ADMIN_ID` (the owner admin).
2. Save the channel's `@handle` or link under **Channel**.
3. Add people. Each needs a name, an 8-digit ID and a mobile number.
4. Share the page address and each person's ID with them.

If a live stream is not picked up (unlisted streams never are), paste its link under **Override URL**.

## Watching on a TV

Use AirPlay or Android screen casting, Chrome or Edge "Cast" from a computer, or sign in on the TV's own browser.

## Checks

```
npm test
```

To check live detection against a channel that is on air:

```
node --env-file=.dev.vars scripts/check-live.mjs @handle
```
