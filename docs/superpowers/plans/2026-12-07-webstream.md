# webStream Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A closed-audience web page that shows a YouTube channel's live stream, with ID sign-in, one instance per ID, and an admin screen.

**Architecture:** One Cloudflare Worker serves a JSON API and static files; D1 (SQLite) holds people, sessions and settings. The browser checks in every 30 seconds and embeds the official YouTube player.

**Tech Stack:** Cloudflare Workers, D1, plain HTML/CSS/ES modules, `node:test` + `node:sqlite`. Node 22.12+ (24.18 installed).

**Spec:** [docs/DESIGN.md](../../DESIGN.md). Read it alongside this plan.

## Global Constraints

- No runtime dependencies, no build step, no UI or grid library. Only dev dependency: `wrangler` ^4.
- Follow the karpathy and ponytail guidelines: minimum code, nothing the spec does not ask for.
- Check-in every `30_000` ms; session silent after `90_000` ms; live result cached `30_000` ms; login limit 5 tries per IP per `900_000` ms.
- User-supplied text reaches the page only through `textContent`.
- Mobile numbers appear only in `/api/admin/*` responses and are never logged.
- `YOUTUBE_API_KEY` never reaches the browser. The user writes `.dev.vars`; the agent never types a real key.
- Times are `Date.now()` milliseconds. IDs are strings everywhere.
- Error copy: 401 login `That ID is not recognised.` · 409 `This ID is already in use.` · 429 `Too many tries. Wait 15 minutes.`
- Commit messages end with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.

## Review Focus

1. Many wrong IDs sent in parallel must not get past the 5-try limit (Task 2).
2. Malformed JSON, `null` or an array as a request body gives 400, never 500 (Task 2).
3. An ID with leading zeros (`00417263`) works end to end; a numeric JSON `id` is refused (Task 3).
4. Names in Hindi/Gujarati script or containing `<img onerror>` are stored and shown as plain text (Task 3).
5. Pasted channel links such as `https://youtube.com/@name/live?si=x` are accepted (Task 1).

## File Structure

| File | Responsibility |
|---|---|
| `src/worker.js` | Routing, sessions, people and stream API, live cache |
| `src/youtube.js` | Input parsing and YouTube Data API calls |
| `schema.sql` | Tables |
| `public/index.html`, `style.css` | The three views |
| `public/app.js` | Login, check-in, player |
| `public/admin.js` | Admin screen |
| `public/lib.js` | Pure functions shared with tests |
| `public/_headers` | Security headers for static files |
| `scripts/check-live.mjs` | Real-world check of live detection |
| `test/helpers.js`, `test/*.test.js` | D1 stand-in and tests |

**Differs from the spec's layout:** YouTube code and admin UI are split into their own files, and tests call the Worker directly (D1 stand-in on `node:sqlite`) instead of running against `wrangler dev`, so time and YouTube can be faked. Task 7 still runs the real thing.

---

### Task 1: Project setup, YouTube module, and the two untested assumptions

**Files:** Create `package.json`, `wrangler.jsonc`, `.gitignore`, `src/youtube.js`, `scripts/check-live.mjs`, `test/youtube.test.js`

**Interfaces — Produces** (`src/youtube.js`):
- `parseChannel(input: string): {handle: string} | {channelId: string} | null`
- `parseVideoId(url: string): string | null`
- `lookupChannel(parsed, key): Promise<{label: string, uploads: string} | null>`
- `findLive(uploads: string, key): Promise<{videoId, title} | null>`
- `checkVideo(videoId, key): Promise<{status: 'live'|'upcoming'|'ended', title: string, embeddable: boolean}>`
- All API calls throw `Error` with YouTube's message on a non-OK response.

- [ ] **Step 1: Set up.** `git init`. `package.json`: `"type": "module"`, scripts `test` = `node --test test/*.test.js`, `dev` = `wrangler dev`, `db:local` = `wrangler d1 execute webstream --local --file=schema.sql`. `.gitignore`: `node_modules`, `.wrangler`, `.dev.vars`. `wrangler.jsonc`: name `webstream`, main `src/worker.js`, compatibility_date `2026-06-01`, `assets.directory` `./public`, D1 binding `DB` / database_name `webstream` / database_id `local`. Run `npm install -D wrangler@4`.

- [ ] **Step 2: Write failing tests** in `test/youtube.test.js`:

```js
test('parseChannel', () => {
  for (const i of ['@NASA', 'https://www.youtube.com/@NASA', 'https://youtube.com/@NASA/live?si=x', 'youtube.com/@NASA/'])
    assert.deepEqual(parseChannel(i), { handle: '@NASA' });
  assert.deepEqual(parseChannel('https://www.youtube.com/channel/UCLA_DiR1FfKNvjuUpBHmylQ'),
    { channelId: 'UCLA_DiR1FfKNvjuUpBHmylQ' });
  for (const i of ['NASA Official', 'https://evil.com/@NASA', ''])
    assert.equal(parseChannel(i), null);
});
test('parseVideoId', () => {
  for (const u of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1', 'https://youtu.be/dQw4w9WgXcQ',
                   'https://youtube.com/live/dQw4w9WgXcQ?si=x', 'https://www.youtube.com/embed/dQw4w9WgXcQ'])
    assert.equal(parseVideoId(u), 'dQw4w9WgXcQ');
  for (const u of ['https://evil.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ', 'https://youtu.be/short'])
    assert.equal(parseVideoId(u), null);
});
test('findLive picks the newest embeddable live', async (t) => {
  const v = (id, live, embeddable, start) => ({ id, snippet: { title: id, liveBroadcastContent: live },
    status: { embeddable }, liveStreamingDetails: { actualStartTime: start } });
  t.mock.method(globalThis, 'fetch', async (url) => Response.json(String(url).includes('/playlistItems')
    ? { items: ['a', 'b', 'c', 'd'].map((id) => ({ contentDetails: { videoId: id } })) }
    : { items: [v('a', 'live', true, '2026-01-01T00:00:00Z'), v('b', 'live', true, '2026-01-02T00:00:00Z'),
                v('c', 'live', false, '2026-01-03T00:00:00Z'), v('d', 'none', true, '2026-01-04T00:00:00Z')] }));
  assert.deepEqual(await findLive('UU1', 'k'), { videoId: 'b', title: 'b' });
});
test('API errors throw', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: { message: 'quotaExceeded' } }, { status: 403 }));
  await assert.rejects(findLive('UU1', 'k'), /quotaExceeded/);
});
```

- [ ] **Step 3:** Run `npm test`. Expected: FAIL (module not found).
- [ ] **Step 4:** Implement `src/youtube.js` with `fetch` and `URL`. Base `https://www.googleapis.com/youtube/v3/`. `channels` `part=snippet,contentDetails` with `forHandle` or `id`; uploads = `contentDetails.relatedPlaylists.uploads`. `playlistItems` `part=contentDetails&maxResults=50`. `videos` `part=snippet,status,liveStreamingDetails`, comma-joined ids. A missing video or `liveBroadcastContent: 'none'` is `ended`.
- [ ] **Step 5:** Run `npm test`. Expected: PASS.
- [ ] **Step 6:** Write `scripts/check-live.mjs`: `node --env-file=.dev.vars scripts/check-live.mjs @handle` prints `LIVE <videoId> <title>` or `NOT LIVE`.
- [ ] **Step 7: Verify detection (needs the user).** The user puts `YOUTUBE_API_KEY=` and `ADMIN_ID=` in `.dev.vars`. Run the script against a channel that is live right now, including a long-running 24/7 one. Expected: the on-air video. **If a live channel prints `NOT LIVE`, stop and tell the user**: the design's fallback changes how fast new streams appear. If there is no key yet, continue and report this as unverified.
- [ ] **Step 8: Verify the sandboxed player.** Temporary `public/sandbox-check.html` with the iframe from Task 5 and any live video ID; open under `npm run dev` in the built-in browser. Expected: video plays, full screen works, clicking title or logo opens nothing. Note whether a cast button appears. **If it does not play, stop and tell the user.** Delete the file.
- [ ] **Step 9:** Commit `feat: project setup and YouTube lookup`.

### Task 2: Database, sign-in and sessions

**Files:** Create `schema.sql`, `src/worker.js`, `test/helpers.js`, `test/session.test.js`

**Interfaces — Produces:**
- `src/worker.js`: `export default { fetch(request, env) }`; `env = {DB, ADMIN_ID, YOUTUBE_API_KEY}`.
- Session cookie `ws=<64 hex>; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`, plus `Secure` on https.
- Inside the worker, `currentUser(request, env): Promise<{id, name, role, tokenHash} | null>`; it refreshes `last_seen`.
- `test/helpers.js`: `makeEnv()` (fresh in-memory DB from `schema.sql`, `ADMIN_ID: '90317264'`, `YOUTUBE_API_KEY: 'k'`); `call(env, method, path, {body, cookie, ip, origin, raw}?): Promise<{status, data, cookie, setCookie}>`; `addPerson(env, {id, name='A', mobile='+911234567', role='audience', enabled=1})`.
- Routes: `POST /api/login {id}` → `{role, name}`; `POST /api/logout` → 204; `GET /api/state` → `{role, name, live: null}`.

- [ ] **Step 1: `schema.sql`**

```sql
CREATE TABLE IF NOT EXISTS person (
  id TEXT PRIMARY KEY CHECK (length(id) = 8 AND id NOT GLOB '*[^0-9]*'),
  name TEXT NOT NULL, mobile TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','audience')),
  enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS session (user_id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, last_seen INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS config (
  id INTEGER PRIMARY KEY CHECK (id = 1), channel TEXT, uploads TEXT, override_video_id TEXT,
  broadcasting INTEGER NOT NULL DEFAULT 1, live_video_id TEXT, live_title TEXT,
  checked_at INTEGER NOT NULL DEFAULT 0, last_error TEXT);
INSERT OR IGNORE INTO config (id) VALUES (1);
CREATE TABLE IF NOT EXISTS login_attempt (ip TEXT PRIMARY KEY, failures INTEGER NOT NULL, window_start INTEGER NOT NULL);
```

- [ ] **Step 2: D1 stand-in** in `test/helpers.js` (the rest of the helpers follow their signatures above; `call` sends `Origin: http://localhost` and `Content-Type: application/json` on non-GET unless overridden, `CF-Connecting-IP: ip`, and `raw` as the unencoded body):

```js
export function makeD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const statement = (sql, args = []) => ({
    bind: (...a) => statement(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
  });
  return { prepare: (sql) => statement(sql) };
}
```

- [ ] **Step 3: Write failing tests** in `test/session.test.js`. Use `t.mock.timers.enable({ apis: ['Date'], now: 1_000_000_000 })` and `t.mock.timers.setTime(...)` to move time. Each bullet is one `test` with these assertions:
  - valid ID → 200 `{role:'audience'}`, cookie has `HttpOnly` and `SameSite=Strict`; the DB holds no raw token.
  - owner `90317264` → 200 `{role:'admin'}` with an empty `person` table.
  - unknown ID and disabled person → 401 with identical bodies.
  - second device (no cookie) while active → 409; same device with its cookie → 200.
  - `Promise.all` of two logins for one ID → statuses sorted equal `[200, 409]`.
  - after 91 s silence another device → 200, and the first cookie's `/api/state` → 401.
  - after 91 s silence with nobody else, the first cookie's `/api/state` → 200.
  - logout → 204, then another device → 200.
  - person disabled or deleted in the DB → `/api/state` 401.
  - 5 wrong IDs from one IP → 401 each, the 6th → 429 even with a valid ID; another IP unaffected; after 15 min → 200.
  - 20 wrong IDs in `Promise.all` → exactly 5 are 401, 15 are 429.
  - bodies `'{'`, `'null'`, `'[]'` → 400; `{id: 12345670}` → 401.
  - wrong or missing `Origin` on POST → 403; wrong `Content-Type` → 415.
- [ ] **Step 4:** Run `npm test`. Expected: the new tests FAIL.
- [ ] **Step 5: Implement.** Token: 32 random bytes as hex; store SHA-256 hex (`crypto.subtle`). All responses `Cache-Control: no-store`; errors `{error}`.
  - Rate limit: count the attempt **before** checking the ID, in one upsert with `RETURNING failures` (reset when the window is older than 15 min); over 5 → 429; give the count back (`failures - 1`) when the ID turns out valid (200 or 409).
  - Claim the slot with exactly this (`?5` = hash of the cookie already sent, or `''`); `changes === 0` → 409. Delete any other session holding the old cookie.

```sql
INSERT INTO session (user_id, token_hash, last_seen) VALUES (?1, ?2, ?3)
ON CONFLICT(user_id) DO UPDATE SET token_hash = ?2, last_seen = ?3
WHERE session.last_seen < ?4 OR session.token_hash = ?5
```

  - `currentUser`: look up by token hash; `user_id === env.ADMIN_ID` (and `ADMIN_ID` non-empty) → `{name:'Owner', role:'admin'}`; otherwise the enabled `person` row; otherwise delete the session and return `null`.
- [ ] **Step 6:** Run `npm test`. Expected: PASS.
- [ ] **Step 7:** Commit `feat: sign-in with one instance per ID`.

### Task 3: People API

**Files:** Modify `src/worker.js`; create `public/lib.js`, `test/people.test.js`

**Interfaces:**
- Consumes: `currentUser`, test helpers.
- Produces (`public/lib.js`): `isValidId(id: unknown): boolean`, `cleanMobile(m: unknown): string | null` (imported by the worker as `../public/lib.js`).
- Routes (admin only; not signed in → 401, audience → 403): `GET /api/admin/people` → `[{id,name,mobile,role,enabled,status}]` with `status` `'disabled'|'online'|'offline'` (Task 4 adds `'watching'`); `POST` `{id,name,mobile,role}` → 201; `PATCH /:id` `{name?,mobile?,role?,enabled?,newId?}` → 200; `DELETE /:id` → 204; `DELETE /api/admin/session/:id` → 204.

- [ ] **Step 1: Write failing tests:**
  - `isValidId` true for `'00417263'`, `'40917263'`; false for `'11111111'`, `'12345678'`, `'87654321'`, `'01234567'`, `'4091726'`, `'4091726a'`, `40917263`.
  - `cleanMobile('+91 98765-43210') === '+919876543210'`; `null` for `'12345'`, `'abc'`, `'+1234567890123456'`.
  - add `00417263` → 201, listed with that exact string, and that person can sign in.
  - duplicate ID, and the owner's ID → 409; obvious or numeric ID, bad mobile, empty or 81-character name, unknown role → 400.
  - name `'<img src=x onerror=alert(1)> प्रिया'` round-trips unchanged.
  - audience → 403 on every admin route; no cookie → 401; `/api/state` for audience contains no mobile.
  - changing ID, disabling, deleting, and force-disconnect each make that person's `/api/state` → 401; a name edit does not.
  - role change applies on the next request without re-login.
  - an admin's own `newId`, `role`, `enabled:false`, or delete → 400; own name change → 200.
  - owner's ID on `PATCH`/`DELETE` → 404; another admin's force-disconnect of the owner → 404.
  - `status` is `online` within 90 s, `offline` after, `disabled` when disabled.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement.** Name is trimmed, 1–80 characters. A "straight run" is every digit +1 or every digit −1, no wrap-around. Delete the person's session before changing ID, disabling or deleting.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit `feat: manage people`.

### Task 4: Live stream

**Files:** Modify `src/worker.js`, `test/helpers.js`; create `test/stream.test.js`

**Interfaces:**
- Consumes: everything in `src/youtube.js`.
- Produces: `getConfig(env): Promise<row>` that refreshes the live fields when stale. `GET /api/state` → `live: {videoId,title} | null` (audience gets `null` when broadcasting is off; admins always get it). `GET /api/admin/stream` → `{channel, overrideVideoId, broadcasting: boolean, live, lastError}`. `PUT /api/admin/stream` `{channel?, overrideUrl?, broadcasting?}` → same shape; empty string clears. `test/helpers.js` adds `fakeYouTube(t, {liveId, videos})` that mocks `fetch`, returns a mutable object and counts calls.

- [ ] **Step 1: Write failing tests:**
  - saving `@NASA` then `/api/state` → that live; unknown channel → 400 and nothing changes.
  - two check-ins within 30 s call YouTube once; after 30 s it refreshes; `Promise.all` of 10 stale check-ins calls the playlist once.
  - live ends → `null`; new live → new `videoId`; replaced between checks → new `videoId`.
  - YouTube returns 403 → last live is kept, `lastError` set; next success clears it.
  - override: valid live URL wins over detection; scheduled → `live: null`; ended → override cleared and detection result returned in the same response; non-YouTube, ended, or non-embeddable URL at save → 400.
  - broadcasting off → audience `null`, admin still sees it.
  - no channel configured → `null` and no YouTube calls.
  - audience status is `watching` only when online, broadcasting and live; an admin is never `watching`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement.** Only the request that wins `UPDATE config SET checked_at = ?now WHERE id = 1 AND checked_at <= ?now - 30000` calls YouTube. Clear an ended override with `WHERE override_video_id = ?old` so a newer one survives. Any change to channel or override resets `checked_at` to 0 and clears the stored live. Errors go to `last_error`, never to the audience.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit `feat: live stream detection and controls`.

### Task 5: Login and viewer screens

**Files:** Create `public/index.html`, `public/style.css`, `public/app.js`, `public/_headers`, `test/lib.test.js`; modify `public/lib.js`

**Interfaces:**
- Consumes: routes from Tasks 2 and 4.
- Produces: `playerAction(shownId: string|null, liveId: string|null, reconnected: boolean): 'keep'|'load'|'remove'` in `lib.js`; in `app.js` `export function api(method, path, body): Promise<data>` (throws `{status, message}`). `app.js` does `(await import('./admin.js')).start(state)` for admins and passes each later state to the returned `{update(state)}`. `index.html` has `#login`, `#viewer`, `#admin` sections.

- [ ] **Step 1: Write failing test:** `playerAction(null,null,false)` keep; `(null,'a',false)` load; `('a','a',false)` keep; `('a','a',true)` load; `('a','b',false)` load; `('a',null,false)` remove.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement** `playerAction`, then the screens per spec §7 and §7.1:
  - ID field `inputmode="numeric" maxlength="8" autocomplete="off"`.
  - Check in every 30 s, and at once on `online` and when the tab becomes visible. A network failure keeps the player. `reconnected` is true on the first successful check-in after the browser fired `offline`. A 401 removes the player and shows login.
  - Player: `https://www.youtube-nocookie.com/embed/<id>?autoplay=1&mute=1&playsinline=1&rel=0`, `sandbox="allow-scripts allow-same-origin allow-presentation"`, `allow="autoplay; fullscreen; encrypted-media; picture-in-picture; remote-playback"`, `allowfullscreen`, `referrerpolicy="strict-origin-when-cross-origin"`, CSS `aspect-ratio: 16/9; width: 100%`. No overlay.
  - Empty state `No live stream right now`. Reload button. "Watch on TV" is a `<details>` listing the routes in spec §7.1.
  - Second tab: `navigator.locks.request('webstream', {ifAvailable: true}, ...)` held for the page's life; if unavailable show `Already open in another tab.` and do not check in.
  - Screen Wake Lock while the player shows, re-requested on visibility; ignore failures.
- [ ] **Step 4:** `public/_headers` for `/*`: `Content-Security-Policy: default-src 'self'; frame-src https://www.youtube-nocookie.com; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Content-Type-Options: nosniff`.
- [ ] **Step 5:** Run `npm test`. Expected: PASS.
- [ ] **Step 6:** Commit `feat: login and viewer screens`.

### Task 6: Admin screen

**Files:** Create `public/admin.js`; modify `public/lib.js`, `public/index.html`, `public/style.css`, `test/lib.test.js`

**Interfaces:**
- Consumes: `api` from `app.js`; admin routes.
- Produces: `filterPeople(people, query): people` (case-insensitive on name, ID, mobile) and `sortPeople(people, key, dir: 1|-1): people` (new array, `localeCompare`) in `lib.js`; `start(state): {update(state)}` in `admin.js`.

- [ ] **Step 1: Write failing tests:** query `'PRI'`, `'4091'`, `'98765'` each match the right row and `''` matches all; sort by name both directions; sorting does not mutate the input.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement** the screen per spec §7: stream form with detection status, error and preview; "Watching now (n)" with name, ID, mobile; people `<table>` in a horizontally scrolling wrapper with search box, header-click sort (default name ascending, `aria-sort`), Add/Edit in a `<dialog>` showing server errors, `confirm()` before delete, Disconnect on online rows. Refresh every 30 s without losing search text, sort, or an open dialog. Build rows with `textContent`.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit `feat: admin screen`.

### Task 7: Run it for real, and the README

**Files:** Create `README.md`; modify `docs/DESIGN.md` (status line, and anything Tasks 1–6 proved wrong)

- [ ] **Step 1:** `npm run db:local` then `npm run dev`. In the built-in browser, sign in as the owner with the test `ADMIN_ID`, and walk the 14 checks in spec §13 that can run locally, at desktop and mobile sizes. Record pass, fail, or not checked for each, with the reason.
- [ ] **Step 2:** Fix any failure with a test first, then re-run `npm test`. Expected: all PASS, no console errors in the browser.
- [ ] **Step 3: README:** getting a YouTube API key, local run, Cloudflare deploy (spec §12, plus pasting the real `database_id` into `wrangler.jsonc`), signing in as owner, TV viewing.
- [ ] **Step 4:** Commit `docs: how to run and host`.

Deploying to Cloudflare is **not** part of this plan: it needs the user's account and their go-ahead. Casting to a real TV and real-phone behaviour can only be checked by the user.
