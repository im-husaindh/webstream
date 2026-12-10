# webStream: Design Document

**Status:** Built. Live detection against the real YouTube API is not yet verified; see README.md.
**Date:** 2026-12-07

---

## 1. Purpose

A small web app that shows the current YouTube live stream of a chosen channel to a closed, invited audience. Admins decide who can watch and what is on. Each person gets in with their own 8-digit ITS ID.

## 2. Read this first: one requirement cannot be fully met

> "User should not be able to access YouTube directly from the video or the inspect tab."

| Part | Achievable? | Why |
|---|---|---|
| Clicking from the player through to YouTube | **Mostly** | The iframe can be sandboxed so it cannot open new tabs or navigate the page. The player's own right-click menu may still offer "Copy video URL". Not yet tested: that the player runs correctly inside this sandbox. |
| Finding the video through DevTools | **No** | The browser must receive the video ID to play it. Anything the browser receives, its user can read (Network tab, DOM, memory). |

Right-click blockers, DevTools detectors and obfuscation only slow down a casual user. We will not build them.

**Branding is hidden on the audience screen (added after approval).** The player cannot be clicked or hovered, YouTube's controls are off, and the frame's top and bottom bands, where YouTube draws its title and logo, are cut from view. The page has its own Sound and Full screen buttons. What can still show: adverts, an error screen, a watermark that is part of the picture, a pause icon and shading for a few seconds at start, and anything on a TV using YouTube's own casting. DevTools still shows the source.

**Policy risk.** This breaks YouTube's embedded-player rules, which forbid hiding the branding and blocking the player's features. YouTube can revoke the API key or stop the embed. Removing the `#player` rules in `public/style.css` and the `inert` and `controls=0` lines in `public/app.js` restores the standard player. See [Required Minimum Functionality](https://developers.google.com/youtube/terms/required-minimum-functionality) and [Developer Policies](https://developers.google.com/youtube/terms/developer-policies).

If the source really must stay secret, YouTube cannot be the source. That means sending your own encoder (for example OBS) to a video service with signed playback links, which is a different project.

## 3. Goals and non-goals

**Goals**
1. Show the live stream of a configured YouTube channel, if one is on air.
2. Two roles, admin and audience. Every person has their own defined 8-digit ITS ID.
3. Only one active instance per ITS ID.
4. Admins (there can be several) can add, update and delete people, control the stream and see who is watching right now.
5. Free to host, easy to run locally, minimal footprint.
6. The audience can watch on computers, tablets and phones, and put it on a TV where their devices allow.

**Non-goals**
- Chat, reactions, recordings, replays (VOD), analytics
- More than one channel on air at a time
- Self sign-up, passwords, email
- Re-streaming or downloading YouTube video

**It has failed if** someone without a valid ITS ID can watch, two devices can watch on one ITS ID, or running it costs money.

## 4. Approaches considered

### 4.1 Getting the video to the viewer

| Option | Hides source | Allowed by YouTube | Cost / footprint | Verdict |
|---|---|---|---|---|
| A. Official embed in a sandboxed iframe, branding clipped | Branding and click-through | No (see §2) | Zero | **Recommended** |
| B. Embed with transparent overlay and custom controls | Click-through only | No | Low | Rejected |
| C. Server pulls the stream and re-serves it | Yes | No | High bandwidth, needs a paid server, YouTube often blocks datacenter IPs | Rejected |

### 4.2 Platform

| Option | Free | Keeps data | Sleeps when idle | Local run | Verdict |
|---|---|---|---|---|---|
| A. Cloudflare Workers + D1 + static assets | Yes | Yes | No | `wrangler dev` | **Recommended** |
| B. Node server + `node:sqlite` | Depends on host | Not on free hosts with temporary disks | Often | `node server.js` | Good if local only |
| C. Node server + hosted database | Yes, two accounts | Yes | Often | Needs network | More moving parts |

**Choice: Workers + D1.** No runtime dependencies, no build step, one development tool (`wrangler`).

## 5. Architecture

```
 Browser (audience / admin)
   |  static HTML/CSS/JS            |  <iframe> youtube-nocookie.com
   |  JSON API (cookie session)     v
   v                              YouTube player
 Cloudflare Worker  ----------->  YouTube Data API v3 (API key stays server-side)
   |
   v
 D1 (SQLite): person, session, config, login_attempt
```

### Project layout

```
webStream/
  docs/DESIGN.md
  public/index.html     login, viewer and admin views in one page
  public/app.js
  public/style.css
  src/worker.js         API, sessions, YouTube lookup
  schema.sql
  test/api.test.js      node:test, run against wrangler dev
  wrangler.jsonc
  package.json
```

## 6. Access and sessions

### 6.1 ITS IDs and roles
- **Passwords are for admins only.** A viewer signs in with the ITS ID alone and never sees a password box. When an ITS ID that belongs to an admin is sent without a password, the server answers "Enter your password." and the screen then shows the password box. This does tell anyone who types an ITS ID whether it is an admin's; that attempt counts toward the sign-in limit (5 per 15 minutes), and a successful sign-in gives the extra try back, so admins are not locked out by their own sign-ins. An admin (and the owner) needs the ITS ID and a password. An admin's first password is their ITS ID (no password row exists yet). Changing it is optional: after signing in on the default password they are offered "Choose your own password?" once per browser session and can press **Skip for now**; everything works either way. An admin can change it later from the Change password button on the admin screen, and may even choose their ITS ID again on purpose. Viewers have no password to change.
- Chosen passwords are 8 to 128 characters and differ from the old one. They are stored only as a PBKDF2-SHA256 hash (100,000 rounds, the most Cloudflare Workers allow) with a random 16-byte salt per password; the round count is stored with each hash so it can be raised later. Checks use constant-time comparison and Unicode normalisation (NFKC).
- An unknown ITS ID, a disabled person, and an admin with a wrong password all give the same answer. Unknown IDs and admins both do one hash, so the response time does not tell them apart. Wrong tries count toward the sign-in limit, and so do wrong current passwords when changing one.
- An admin can **reset** another admin's password: it goes back to their ITS ID, they are signed out, and are offered a new password again at next sign-in (the button appears on admin rows only). Changing a person's ITS ID or role, or deleting them, also drops their password, so a promoted viewer starts on the default password. Admins cannot reset their own; the owner (the `ADMIN_ID` secret) is not in the list and chooses a password the same way. If the owner forgets it, delete their row: `npx wrangler d1 execute webstream --local --command "DELETE FROM credential WHERE user_id = 'THE_OWNER_ID'"` (add `--remote` for Cloudflare).
- Every person has one 8-digit ITS ID, **defined by an admin** when the person is added. It must be unique and is stored as text so leading zeros survive.
- Obvious ITS IDs are refused: one repeated digit (`11111111`) and straight runs (`12345678`, `87654321`).
- A person is either `admin` or `audience`. There can be any number of admins, and any admin can manage everyone, including other admins.
- **Owner admin:** the server secret `ADMIN_ID` is always an admin. It creates the first accounts and cannot be edited or deleted in the app, so you can never be locked out.
- An admin cannot delete, disable, demote or change the ITS ID of their own account.
- Each person has a **name, ITS ID and mobile number**, all required. A mobile number is 7 to 15 digits with an optional leading `+`; spaces and dashes are removed on save. Two people may share a number. It is contact information only: not used to sign in, and no SMS is sent.

### 6.2 One instance per ITS ID

**Rule: a second login is not silent.** When the ITS ID is already signed in elsewhere and the password is right, the second device is asked "This ITS ID is signed in on another device. Sign it out there and continue here?". Yes signs the first device out (its next check-in, within 30 seconds, sends it to the sign-in screen) and signs the second one in. No leaves everything as it was. Sign-in without that confirmation still gets 409 "This ITS ID is already in use." and a wrong password never signs anyone out.

- The `session` table has the user as its primary key, so the database allows only one session per ITS ID.
- Login claims the slot in a single statement, so two simultaneous logins cannot both win:

```sql
INSERT INTO session (user_id, token_hash, last_seen) VALUES (?1, ?2, ?3)
ON CONFLICT(user_id) DO UPDATE SET token_hash = ?2, last_seen = ?3
WHERE session.last_seen < ?4;   -- ?4 = now - 90s; 0 rows changed means "in use"
```

- The open page checks in every 30 seconds. After 90 seconds of silence another device may claim the ITS ID.
- Silence alone does not log you out: if nobody else claimed the ITS ID, your next check-in is accepted.
- Reloading, or reopening in the same browser, keeps your session.
- A second tab in the same browser is blocked with the browser's Web Locks API. This is a convenience check and a determined user can bypass it.
- Logout frees the ITS ID at once. An admin can force-disconnect anyone.
- If an admin's browser is lost, they wait 90 seconds and sign in again.
- The one-instance rule applies to admins too: two admins can work at once, but not on the same ITS ID.

### 6.3 Cookie
Random 256-bit token in an `HttpOnly`, `SameSite=Strict` cookie, `Secure` over HTTPS. Only its SHA-256 hash is stored.

## 7. Roles and screens

```
LOGIN                    VIEWER
+------------------+     +-------------------------+
| Enter your ITS ID|     | Title  ITS ID  Sign out |
|  [ _ _ _ _ _ _ ] |     | +---------------------+ |
|     [ Enter ]    |     | |     live player     | |
|                  |     | +---------------------+ |
+------------------+     |  or "No live stream     |
                         |      right now"         |
                         | controls on the picture |
                         +-------------------------+

ADMIN
+------------------------------------------------------------------------+
| Stream                                                          Logout |
|  Channel [@handle        ] Save     Override URL [            ] Save   |
|  Now: LIVE "Sunday talk"            Broadcasting [on/off]  [ preview ] |
+------------------------------------------------------------------------+
| Watching now (1): Sam, 40917263, +91 98765 43210                       |
+------------------------------------------------------------------------+
| People   Search [                    ]                         [ Add ] |
|                                                                        |
|  Name ^   ITS ID        Mobile        Role      Status     Actions         |
|  Priya    58203914  +919812345678 admin     online     Edit  Delete    |
|  Sam      40917263  +919876543210 audience  watching   Edit  Delete    |
+------------------------------------------------------------------------+
```

**Audience:** sign in, watch if live, otherwise see a waiting message that updates by itself.

**Admin**
- Watching now: a count and list (name, ITS ID and mobile) of audience members currently on the live player, refreshed every 30 seconds.
- People table, with full create, read, update and delete:
  - Columns: name, ITS ID, mobile, role, status (watching, online, offline, disabled), actions.
  - **Search:** one box that filters as you type on name, ITS ID or mobile.
  - **Sort:** click any column header; click again to reverse. Default is name, A to Z.
  - **Add / Edit:** a form for name, ITS ID, mobile, role and enabled. Errors (ITS ID taken, bad number) show on the form.
  - **Delete:** asks for confirmation first. **Sign out** is on every row and is active when the person is signed in, even if their page is currently silent. They can sign in again; disable them to keep them out.
  - Plain HTML table and `<dialog>`, no grid library. Search and sort run in the browser, which is comfortable up to a few thousand people; there are no pages.
  - On narrow screens the table scrolls sideways.
- Stream: set the channel, paste a specific video URL to override detection, turn broadcasting on or off, preview.

**What "watching" means:** an audience member who checked in within the last 90 seconds while the stream is live and broadcasting is on. Someone who closes the tab can stay listed for up to 90 seconds (logout removes them at once). The app cannot tell if their video is paused, muted or in a background tab. Admins previewing the stream are not counted. With nothing on air the list is empty; "online" in the people list still shows who is waiting.

Deleting or disabling a person, or changing their ITS ID, ends their session; a viewer is removed at the next check-in (within 30 seconds). A role change applies on the person's next request.

### 7.1 Devices and casting

**Devices.** One responsive page, no separate mobile app. Current versions of Chrome, Edge, Safari and Firefox on Windows, macOS, Android, iPhone and iPad.
- The player keeps a 16:9 shape, fills the width, and works in portrait, landscape and full screen (`playsinline` so iPhone does not force full screen).
- The login field opens the number keypad. Buttons are large enough to tap.
- Browsers often block autoplay with sound, so the stream starts muted with a **Tap for sound** button on the picture.
- The audience screen and the admin preview use the same player. There is no play/pause control: a live stream just plays. A play button appears only if the browser or a media key stopped it.
- The player has its own controls on the picture (mute, volume on devices with a mouse, **LIVE** to load the stream again at the newest moment, reload, full screen). They fade after 3 seconds; move the mouse or tap to bring them back. Keys: M, F.
- Loading, paused, ended and error states cover the picture with our own screen. On iPhone, full screen fills the browser window.
- The screen is kept awake while the player is showing (Screen Wake Lock, where supported).

**Getting it on a TV**

| Route | How | Notes |
|---|---|---|
| Screen mirroring | AirPlay on Apple devices, Smart View or "Cast screen" on Android | The device stays in control, so stream changes and admin removal still apply |
| Browser casting | Chrome or Edge on a computer: menu, then "Cast" | Casts the tab; same control as above |
| TV's own web browser | Open the page on the TV and sign in with the ITS ID | TV counts as the one instance, so log out elsewhere first |
| Cast button in the YouTube player | Shown by YouTube on some devices | We allow it but cannot promise it appears. **Untested.** The TV may then play straight from YouTube, so it may not follow stream changes or removal until casting is restarted |

The audience screen shows no TV instructions; these steps are in the README.

**Not building:** our own Chromecast button. It needs a custom TV receiver app and a paid developer registration (a one-time $5), and the TV would play outside the app's control.

## 8. Finding the live stream

**"Channel name" means the @handle or channel URL.** Display names are not unique, so they are not accepted.

1. When the admin saves a handle: `channels.list?forHandle=` returns the channel ID and its uploads playlist.
2. To check for live: `playlistItems.list` for the 50 newest uploads, then `videos.list` on those IDs. Pick the one with `liveBroadcastContent = "live"` that is embeddable. If several, the most recently started.
3. The result is cached for 30 seconds. It is refreshed only when someone is checking in, so an idle app makes no API calls.
4. If an override URL is set, it wins over detection while that video is live or scheduled (checked with `videos.list`, same cache). Once it ends, the override is cleared and automatic detection resumes, so a replacement stream is not missed.

**Why not `search.list`?** It can filter for live streams directly but has a small daily limit of its own (reported as 100 calls a day since June 2026; confirm in Google's console).

**Unverified assumption, to test before building on it:** an in-progress live stream appears in the uploads playlist. If it does not, we fall back to `search.list` with a longer cache, and the override URL still works. That fallback would make a new stream take up to about 15 minutes to appear, so test this first.

**Will not play:** private streams, streams with embedding disabled, some age-restricted streams. Unlisted streams are not auto-detected; use the override URL.

### 8.1 When the stream changes

The audience page updates itself. Nobody has to reload.

| What happens | What the viewer sees |
|---|---|
| Stream ends or fails | Player is removed, "No live stream right now" |
| A new live is created | Player loads the new stream |
| Old ends and new starts between two checks | Player switches straight to the new stream |
| Broadcaster's network drops briefly and YouTube keeps the same live | Nothing changes on our side; the YouTube player buffers and resumes |
| Viewer's own network drops | Page keeps retrying; when the browser is back online or the tab is shown again, it checks at once and reloads the player if the connection was lost |
| YouTube API error or quota used up | Last known stream stays on screen; the admin sees the error |

- Every check-in returns the current video ID. The page rebuilds the player only when that ID changes (or after reconnecting), so normal viewing is not interrupted.
- **Expected delay:** usually within about 60 seconds of YouTube reporting the change (30-second cache plus 30-second check-in). YouTube itself can take longer to mark a stream ended or live.
- If the player freezes while the video ID stays the same, the app cannot detect it. A **Reload player** button covers that case.

## 9. API

All bodies are JSON. State-changing requests must send `Content-Type: application/json` and have a matching `Origin`.

| Method and path | Who | Purpose | Notable responses |
|---|---|---|---|
| `POST /api/login` `{id, password, takeOver?}` | anyone | Start a session, returns role and `defaultPassword` | 401 ITS ID or password wrong, 409 in use, 429 too many tries |
| `POST /api/password` `{current, next}` | signed in | Choose a password | 204, 400 weak or same, 401 current wrong, 429 |
| `POST /api/admin/people/:id/reset-password` | admin | Back to the ITS ID, sign the person out | 204, 400 yourself, 404 |
| `POST /api/logout` | signed in | End session | 204 |
| `GET /api/state` | signed in | Check-in and current stream: `{role, live: {videoId, title} \| null}` | 401 session ended |
| `GET /api/admin/people` | admin | List with mobile, role and status | |
| `POST /api/admin/people` `{id, name, mobile, role}` | admin | Add | 400 invalid ITS ID or mobile, 409 ITS ID taken |
| `PATCH /api/admin/people/:id` `{name?, mobile?, role?, enabled?, newId?}` | admin | Update | 400, 404, 409 ITS ID taken |
| `DELETE /api/admin/people/:id` | admin | Delete | 204, 404 |
| `DELETE /api/admin/session/:id` | admin | Force-disconnect | 204 |
| `GET /api/admin/stream` | admin | Settings and detection status, including errors | |
| `PUT /api/admin/stream` `{channel?, overrideUrl?, broadcasting?}` | admin | Change settings | 400 unknown channel or URL |

When broadcasting is off, audience `state` returns `live: null`. The video ID is never sent to anyone who is not signed in.

## 10. Data model

```sql
person        (id TEXT PRIMARY KEY CHECK (length(id) = 8 AND id NOT GLOB '*[^0-9]*'),
               name TEXT NOT NULL, mobile TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('admin','audience')),
               enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL)
session       (user_id TEXT PRIMARY KEY,   -- person.id, or the owner's ADMIN_ID
               token_hash TEXT NOT NULL UNIQUE, last_seen INTEGER NOT NULL)
config        (one row: channel_handle, uploads_playlist, override_video_id, broadcasting,
               live_video_id, live_title, checked_at, last_error)
login_attempt (ip TEXT PRIMARY KEY, failures INTEGER NOT NULL, window_start INTEGER NOT NULL)
```

## 11. Security

| Threat | Control |
|---|---|
| Guessing ITS IDs or passwords | 5 failures per IP (IPv6: per /64) per 15 minutes, same error for unknown ITS IDs, disabled people and wrong passwords, obvious ITS IDs refused |
| Stolen database | Only salted PBKDF2 hashes are stored; people who have not yet chosen a password have none stored, which is the weak spot below |
| Shared or leaked ITS ID | One active instance; an admin can disable it or change it |
| Stolen cookie | `HttpOnly`, `Secure`, token hashed at rest, ends on logout, delete or ITS ID change |
| Cross-site requests | `SameSite=Strict` plus `Origin` check |
| Script injection via names or video titles | Rendered with `textContent` only; strict Content-Security-Policy |
| Exposure of mobile numbers | Returned only by admin endpoints, never to the audience or into logs |
| API key exposure | Server secret, never sent to the browser |

**Personal data:** mobile numbers are stored readable. Collect them with the person's consent, and delete people who no longer need access; deleting removes their number.

**Accepted risk:** every viewer, and any admin who keeps the default password, is protected only by the ITS ID, so anyone who knows it can sign in as them. For a viewer that is by design; an admin should choose their own password, since an admin ITS ID that leaks hands over the admin screens. Admins should hand out ITS IDs only to the person and reset a password if an account looks taken over. Per-IP limits slow one attacker but not a distributed one. ITS IDs are stored readable so admins can look them up. No pepper and no per-account lockout (a lockout would let anyone lock a victim out); add a secret pepper if the database could leak without the secrets.

## 12. Running and hosting

**Needs:** Node.js 22 or newer, a free Google Cloud API key with YouTube Data API v3 enabled, and (for hosting) a free Cloudflare account.

**Local**
```
npm install
npx wrangler d1 execute webstream --local --file=schema.sql
npm run dev        # http://localhost:8787
```
Secrets `ADMIN_ID` (the owner admin) and `YOUTUBE_API_KEY` go in `.dev.vars` (never committed).

**Hosted**
```
npx wrangler d1 create webstream
npx wrangler d1 execute webstream --remote --file=schema.sql
npx wrangler secret put ADMIN_ID
npx wrangler secret put YOUTUBE_API_KEY
npx wrangler deploy
```

**Free-tier room** (figures to confirm against current [Workers](https://developers.cloudflare.com/workers/platform/limits/) and [D1](https://developers.cloudflare.com/d1/platform/limits/) docs)
- 100,000 requests a day. At one check-in per 30 seconds that is roughly 800 viewer-hours a day, for example 200 people watching 4 hours.
- Each check-in writes one row; the reported D1 limit is 100,000 writes a day, so the same ceiling applies.
- YouTube API: about 4 units a minute while watched, at most about 5,800 of 10,000 units a day.
- Video bandwidth comes from YouTube, not from this app.

## 13. Done means

1. A valid audience ITS ID signs in and sees the live stream; an invalid one does not.
2. A second device using the same ITS ID is asked first; if it confirms, the first device is signed out and the second signed in, and a wrong password signs nobody out.
3. Two simultaneous logins on one ITS ID: exactly one succeeds.
4. Any admin can add a person with a chosen ITS ID, rename, change ITS ID or role, disable and delete; a removed viewer loses the player within 30 seconds. A duplicate or obvious ITS ID is refused.
   Admins see every current viewer in "Watching now", and a viewer who logs out leaves the list at the next refresh.
5. Turning broadcasting off removes the player for the audience.
6. With no stream on air, viewers see the waiting message, and the player appears when one starts.
7. Audience requests to `/api/admin/*` are refused.
8. The sixth wrong ITS ID or password within 15 minutes gets 429.
8a. A viewer signs in with the ITS ID alone. An admin needs the password; on the default one they can use everything, are offered a change once and can skip it. An admin reset puts them back on the default.
9. The audience player shows no YouTube title, logo or controls while playing, and cannot be clicked through to YouTube.
10. The same code runs locally and on Cloudflare.
11. When a live ends and a new one starts, open audience pages switch to it without a reload, including when an override URL was set.
12. The login and viewer screens are usable on a phone, tablet and computer, in portrait and landscape, and the stream can be mirrored or cast to a TV.
13. The people table can be searched by name, ITS ID or mobile and sorted by any column, and add, edit and delete all work from it.
14. A second admin added in the app can sign in and manage people; no admin can remove their own access, and the owner admin cannot be edited.

## 14. Decisions needed from you

Each has a default that will be used unless you change it.

| # | Question | Default |
|---|---|---|
| 1 | The source cannot be hidden from DevTools (§2). Accept click-blocking only, including the policy risk? | Yes, sandboxed embed |
| 2 | Second login on one ITS ID: refuse it, or kick the first one out? | Ask the second device; sign the first out only if it confirms |
| 3 | Is Cloudflare acceptable as the free host? | Yes |
| 4 | One channel on air at a time? | Yes |
| 5 | Is TV viewing through mirroring, browser casting or the TV's browser enough, without our own Chromecast button? | Yes |
