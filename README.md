# webStream

Shows a YouTube channel's live stream to an invited audience who sign in with an 8-digit ITS ID. Admins manage people and the stream. Design: [docs/DESIGN.md](docs/DESIGN.md).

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

After updating an existing install, run `npm run db:local` again (on Cloudflare: `npx wrangler d1 execute webstream --remote --file=schema.sql`); it only adds the new password table.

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

## Run with Docker (instead of 2 and 3)

Needs `.dev.vars` filled in as in step 2.

```
docker build -t webstream .
```

```
docker run -p 127.0.0.1:8787:8787 -v "${PWD}/.dev.vars:/app/.dev.vars:ro" -v webstream-data:/app/.wrangler webstream
```

Open http://localhost:8787. The `webstream-data` volume keeps your people and settings when the container is replaced. The container only listens on the machine itself (`127.0.0.1`), so put HTTPS in front of it with Tailscale Funnel, which also gives phones and TVs a public address:

```
tailscale funnel --bg 8787
```

Funnel must be enabled once in your Tailscale admin console. The app reads each visitor's address from the `X-Forwarded-For` header Funnel sets, for the sign-in limit.

## Your own domain with Cloudflare Tunnel, and more services later

One tunnel serves every service on the server, so a new service never needs a router change or a new tunnel.

1. Once on the server: `docker network create edge`.
2. In Cloudflare (Zero Trust, Networks, Tunnels) create a tunnel, copy its token, and save it on the server as `~/apps/edge/.tunnel.env` containing `TUNNEL_TOKEN=...`.
3. Copy `deploy/edge/docker-compose.yml` to `~/apps/edge/` and run `docker compose up -d` there.
4. Add a **public hostname** per service in the tunnel, for example `live.example.com` pointing at `http://webstream:8787`.

To add another service later: join its container to the `edge` network (with a network alias as its name), then add one more public hostname in the dashboard pointing at `http://<alias>:<port>`.

## 4. First use

1. Sign in with your `ADMIN_ID` (the owner admin).
2. Save the channel's `@handle` or link under **Channel**.
3. Add people. Each needs a name, an 8-digit ITS ID and a mobile number.
4. Share the page address and each person's ITS ID with them. Their first password is their ITS ID; the app offers a new one at first sign-in and they can skip it. **Reset password** in the People table sets it back.

If the owner forgets their password, remove it and sign in with the `ADMIN_ID` again:

```
npx wrangler d1 execute webstream --local --command "DELETE FROM credential WHERE user_id = 'YOUR_ADMIN_ID'"
```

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
