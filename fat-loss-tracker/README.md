# Fat-Loss Tracker

A personal, phone-first web app for a cut: daily calorie and protein targets, a quick food log, workouts, morning weigh-ins, and a 7-day weight trend. Installable on an iPhone home screen.

## Stack and assumptions (review these first)

### Stack

| Piece | Choice | Why |
|---|---|---|
| Server | Node.js 22 + Express | A server is required for the Apple Health endpoint. Express is the most widely documented option. |
| Database | SQLite (one file, via `better-sqlite3`) | No database server to run or pay for. One file to back up. Plenty for one person. |
| Front end | Plain HTML, CSS and JavaScript | No framework and no build step: edit a file, refresh the page. |
| Chart | Hand-written SVG in `public/app.js` | About 80 lines; avoids a chart library. |
| Login | One password (`APP_PASSWORD`) and a 90-day cookie | Single user for now. |
| Shortcut auth | A personal API token, created in Settings | Sent as `Authorization: Bearer ...`. |
| Tests | Node's built-in test runner | No extra dependencies. |

The only two dependencies are `express` and `better-sqlite3`.

### Assumptions I made

**Where the code lives**

1. This repository is the live cake-ball shop website, so the tracker lives entirely in this `fat-loss-tracker/` folder and nothing outside it was changed. **I recommend moving this folder into its own private repository** before deploying. If this branch were merged into the branch GitHub Pages serves, the tracker's source files (no secrets, but still) would become downloadable from the shop's domain.

**Rules**

2. **Workout add-back** is 50% of the day's *total* workout active calories, rounded to the nearest calorie. Several workouts in a day are added together.
3. **Protein** is tracked against 180 g with no upper limit; calories "left" goes negative and shows as "over target" in red text.
4. **7-day average** for a day is the mean of whatever weigh-ins exist in that day and the 6 before it. Missed days are skipped, not guessed.
5. **Stall check**: the suggestion appears when today's 7-day average is not lower than the 7-day average from 14 days ago, compared at the 0.1 lb precision the app displays (so 204.1 → 204.1 counts as "hasn't dropped"). Both averages must be built from at least 4 weigh-ins, so a couple of stray readings can't trigger it.
6. **The base target never changes on its own.** The suggestion has two buttons: "Lower to 1,950" applies it; "Not now" hides it for 7 days.
7. After any change to the base target (accepted suggestion or edited in Settings), the app waits a full 14 days before suggesting again, to give the new target time to work.
8. **I added a floor of 1,600 calories** ("Lowest base target" in Settings). The app stops suggesting cuts that would go below it. You didn't ask for this; change or lower it in Settings if you disagree.
9. No suggestion is made once the 7-day average reaches the goal weight.
10. "Start weight" (212) is a setting, used only for the progress bar and "lb lost".

**Data and days**

11. "Today" is your phone's local date. The server only guesses the date when the Shortcut omits it, using the time zone in Settings (default `America/Chicago`; change it if that's wrong for you).
12. One weigh-in per day. Saving again that day replaces it, whether it came from you or Apple Health.
13. Units are pounds, calories and grams only.
14. You can step back to earlier days on the Today screen to fix or add entries; you can't log future days.
15. The app needs a connection to load and save data. Offline, the installed app opens but shows a "can't reach the server" message.

**Not included in v1**

16. No food database or barcode scanning, no editing an entry in place (delete and re-add), no data export screen (the database is a single file; see Backups).

## What the app does

- **Today**: the day's calorie target (base, plus half of workout active calories), calories and protein eaten and left, a quick food form, saved foods you can re-log with one tap, workout entry, and the morning weigh-in.
- **Progress**: 7-day average, pounds lost and to go, a progress bar toward the goal, and a chart of daily weigh-ins with the 7-day average. Touch the chart to read any day.
- **Settings**: every number above is editable, plus the Apple Health token.

## Run it locally

You need [Node.js](https://nodejs.org) 22 or newer.

```bash
cd fat-loss-tracker
npm install
cp .env.example .env      # then open .env and set APP_PASSWORD
npm start
```

Open <http://localhost:3000> and log in with the password you set. The database is created at `data/tracker.db` on first start.

Other commands:

```bash
npm run dev    # same, but restarts when you edit a server file
npm test       # runs the tests for the rules in src/logic.js
```

To try it on your iPhone before deploying, connect the phone to the same Wi-Fi and open `http://<your-computer's-IP>:3000`. "Add to Home Screen" works there, but the offline shell needs HTTPS, which you get after deploying.

## Deploy it

The app needs a host that runs Node and gives you a **persistent disk** for the SQLite file. Without a persistent disk, your data is erased on every deploy.

I have not deployed this myself; the steps below follow each host's standard Node setup.

### Railway

The shop's commit history mentions a Railway API, so you likely already have an account.

1. New Project → Deploy from GitHub repo → pick the repository.
2. In the service's **Settings**, set **Root Directory** to `fat-loss-tracker` (skip this if you moved it to its own repo).
3. Add a **Volume** and mount it at `/data`.
4. Under **Variables**, add:
   - `APP_PASSWORD` = a long passphrase
   - `DATABASE_PATH` = `/data/tracker.db`
5. Under **Networking**, generate a domain. Railway provides HTTPS and sets `PORT` for you.

### Any other host (Fly.io, Render, a VPS)

The requirements are the same everywhere:

- Run `npm install` then `npm start`, with Node 22+.
- Set `APP_PASSWORD`, and set `DATABASE_PATH` to a file on a persistent disk.
- Serve it over HTTPS (needed for the login cookie to be secure and for the home-screen app to work offline).

### Install on your iPhone

1. Open your deployed address in **Safari** and log in.
2. Tap Share → **Add to Home Screen**.
3. Open it from the home screen. It runs full screen and stays logged in for 90 days.

### Backups

Everything is in the one file at `DATABASE_PATH`. Copy that file to back up; put it back to restore. If the server is running, copy the `-wal` file next to it as well, or use `sqlite3 tracker.db ".backup backup.db"`.

## Claude-hosted copy (no server)

`claude-artifact/` holds a second way to run the same app: as a single page hosted on your Claude account, opened from the Claude app or claude.ai. It exists so the tracker can be used on a phone before a server is deployed.

- Same screens (`public/app.js`), same styles, same rules (`src/logic.js`).
- `claude-artifact/store.js` stands in for the server and saves to the page's Claude database: one document per day, plus one for settings and one for saved foods. Only the page's owner can read or write them.
- `node claude-artifact/build.js` glues those files into `claude-artifact/index.html`, which is the file that gets published. Re-run it after changing any of them.

Differences from the deployed server version:

- **No Apple Health endpoint.** There is no address for a Shortcut to send to.
- No password screen (Claude's own sign-in protects it) and no Add to Home Screen install.
- **Its data is separate.** Entries made here do not appear in a deployed server copy, and there is no import between the two yet.
- It loads at most 1,000 documents, which is about 2.7 years of days.

## Apple Health via an iOS Shortcut

A website can't read Apple Health, so a Shortcut on your phone reads it and sends it to this endpoint.

### The endpoint

```
POST https://YOUR-APP-ADDRESS/api/health
Authorization: Bearer YOUR_TOKEN
Content-Type: application/json
```

Create the token in the app: **Settings → Apple Health → Create token**. It is shown once; copy it into the Shortcut. Creating a new one disables the old one.

### The exact JSON to send

```json
{
  "date": "2026-12-20",
  "active_calories": 412,
  "weight_lb": 204.3
}
```

| Field | Required | Meaning |
|---|---|---|
| `date` | No | The day the numbers belong to, as `YYYY-MM-DD`. If left out, the server uses today in your Settings time zone. Sending it is safer. |
| `active_calories` | No | Workout active calories for that day, as a number. Replaces any earlier Apple Health value for that day. `0` clears it. |
| `weight_lb` | No | That morning's weight in pounds. Replaces that day's weigh-in. |
| `weight_kg` | No | Use instead of `weight_lb` if Health is set to kilograms; the server converts it. |

Send only the fields you have. Numbers may be sent as numbers or as text (`"412"`), since Shortcuts sometimes sends text.

A successful reply:

```json
{
  "ok": true,
  "saved": { "date": "2026-12-20", "active_calories": 412, "weight_lb": 204.3 },
  "calorie_target": 2306,
  "calories_left": 2306
}
```

Errors come back as `{ "error": "..." }` with status 401 (bad or missing token) or 400 (a field is wrong).

**It is safe to run the Shortcut many times a day.** Each run replaces that day's Apple Health values instead of adding to them. Workouts you type in by hand are kept separately and added on top, so don't enter the same workout both ways.

Test it from a computer:

```bash
curl -X POST https://YOUR-APP-ADDRESS/api/health \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"date":"2026-12-20","active_calories":400,"weight_lb":204.3}'
```

### Building the Shortcut

I could not test this on a phone, so treat the action names as a guide; they can differ slightly between iOS versions.

1. **Format Date**: Current Date, custom format `yyyy-MM-dd`.
2. **Find Health Samples**: Type is *Active Energy*, Start Date is *today*. Then **Calculate Statistics** → *Sum*.
3. **Find Health Samples**: Type is *Weight*, Start Date is *today*, sort by Start Date (latest first), limit 1.
4. **Get Contents of URL**:
   - URL: `https://YOUR-APP-ADDRESS/api/health`
   - Method: `POST`
   - Headers: `Authorization` = `Bearer YOUR_TOKEN`
   - Request Body: JSON, with `date` (from step 1), `active_calories` (step 2) and `weight_lb` (step 3)
5. Optional: add a Personal Automation to run it at a set time each evening, plus once after your morning weigh-in.

**One decision for v2:** Health's "Active Energy" for a day counts all movement (walking around included), not just the lifting session. Your rule is about *workout* calories, so sending the whole day's total would raise your target more than you intend. Either have the Shortcut read only the workout's energy, or keep entering workout calories by hand and send only weight.

## How the code is organized

```
fat-loss-tracker/
  server.js           Starts everything: database, login, API, static files
  src/
    logic.js          THE RULES: targets, rolling average, stall check, progress
    db.js             Database tables and the default settings
    auth.js           Password login (cookie) and API token (Shortcut)
    routes.js         The JSON API: one short function per endpoint
  public/
    index.html        Page shell and tab bar
    app.js            All screens: fetch data, write HTML, handle taps
    styles.css        Styles; light and dark colors defined once at the top
    sw.js             Service worker (makes it installable; never caches your data)
    manifest.webmanifest, icons/
  claude-artifact/
    store.js          Server stand-in for the Claude-hosted copy
    build.js          Builds claude-artifact/index.html from the files above
    index.html        Generated; don't edit by hand
  test/logic.test.js  Tests for the rules
```

Where to change common things:

- **A rule or formula** → `src/logic.js`, then run `npm test`.
- **A default number** → change it in the app's Settings. (`DEFAULT_SETTINGS` in `src/db.js` only applies to a brand-new database.)
- **How a screen looks** → `renderToday`, `renderProgress` or `renderSettings` in `public/app.js`, and `public/styles.css`.
- **A new API endpoint** → add a `router.get/post(...)` block in `src/routes.js`.

### API reference (used by the app itself)

All of these need the login cookie, except `/api/login` and `/api/health`.

| Method and path | Purpose |
|---|---|
| `POST /api/login`, `POST /api/logout` | Log in with `{ "password" }`, log out |
| `GET /api/day?date=&today=` | Everything for the Today screen |
| `POST /api/food-entries`, `DELETE /api/food-entries/:id` | Log or remove food |
| `GET /api/foods`, `DELETE /api/foods/:id` | Saved foods |
| `POST /api/workouts`, `DELETE /api/workouts/:id` | Workouts |
| `PUT /api/weigh-ins`, `DELETE /api/weigh-ins/:date` | Weigh-ins |
| `GET /api/progress?today=` | Stats and chart points |
| `GET /api/settings`, `PUT /api/settings` | Settings |
| `POST /api/suggestion/accept`, `POST /api/suggestion/snooze` | Answer the stall suggestion |
| `POST /api/token` | Create or replace the API token |
| `POST /api/health` | Apple Health Shortcut (API token) |

## Adding accounts later

The data is ready for it: there is a `users` table, and every other table has a `user_id`. Every query already filters by `req.userId`. Today that is always user 1. To add accounts:

1. Add `email` and `password_hash` columns to `users`, and a sign-up screen.
2. In `src/auth.js`, make `login` look up the user by email instead of comparing against `APP_PASSWORD`, and store that user's id in the session.
3. In `src/db.js`, create a settings row whenever a user is created (today it is done once for user 1).

Nothing in `src/routes.js` or `src/logic.js` needs to change.

## Security notes

- The password is checked on the server; the browser only holds a random session cookie (`HttpOnly`, `SameSite=Lax`, and `Secure` over HTTPS).
- Session and API tokens are stored only as SHA-256 hashes, so a leaked database file doesn't reveal them.
- Wrong passwords are limited to 10 per 15 minutes.
- Use a long passphrase for `APP_PASSWORD`: it is the only thing protecting the app.
