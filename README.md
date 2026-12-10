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

## Several services behind one address

Caddy is the parent: it listens on one port (`127.0.0.1:8080`), Tailscale Funnel points at it, and it sends each request to the right service by path. webStream is the default route and stays at the root.

1. Once on the server: `docker network create edge`.
2. Copy `deploy/edge/` to `~/apps/edge/` and run `docker compose up -d` there.
3. Point Funnel at it: `tailscale funnel --bg 8080`.

To add another service: put its container on the `edge` network with a network alias, then add a block to `~/apps/edge/caddy/Caddyfile` above the default route and reload:

```
handle_path /blog/* {
	reverse_proxy blog:3000
}
```

```
docker exec edge-caddy-1 caddy reload --config /etc/caddy/Caddyfile
```

The service sees its own paths without the `/blog` prefix, but its links and assets must still work under `/blog`. Give each service its own cookie name, because they share one hostname.

The Docker image starts the app with `CLIENT_IP_HEADER=X-Forwarded-For`, so the sign-in limit counts each visitor separately behind Caddy and Funnel. Only set that where visitors cannot reach the app directly.

## 4. First use

1. Sign in with your `ADMIN_ID` (the owner admin).
2. Save the channel's `@handle` or link under **Channel**.
3. Add people. Each needs a name, an 8-digit ITS ID and a mobile number.
4. Share the page address and each person's ITS ID with them. Viewers sign in with their ITS ID alone. Admins are asked for a password after typing their ITS ID: their first one is their ITS ID, the app offers a new one at first sign-in and they can skip it. **Reset password** on an admin row sets it back.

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
