# Deploying Till Next Election to cPanel (senaycreatives)

This app lives in the `client/` subdirectory and is a **single SvelteKit SSR app** — the UI and its
`/api/...` routes are the *same* Node server (mongoose + `node:crypto`, so Node runtime, not edge).
It is **not** a static frontend + separate backend; there is nothing to split across two subdomains.

It is built with **`@sveltejs/adapter-node`** into a standalone `build/index.js` server and runs as
one cPanel **Passenger Node app** on **`bynextelection.senaycreatives.com`**. The `-ap` subdomain
(`bynextelectionap.senaycreatives.com`) just 301-redirects to it.

> Previously this app targeted Vercel (`@sveltejs/adapter-vercel` + `vercel.json` cron). Those are
> gone — the adapter is now `adapter-node` and the cron is a cPanel cron job (steps 5–6 below).

## 1. CI/CD — GitHub Actions → FTP

`.github/workflows/deploy.yml` runs on every push to `main`:

- builds the app in `client/` with `adapter-node`, **bundling runtime deps (mongoose, …) into
  `build/`** via `ssr.noExternal` in `vite.config.ts`,
- stages a **small payload** (`build/`, `package.json`, `package-lock.json`, `tmp/restart.txt`),
- FTP-uploads it to the app's Application Root, and
- rewrites `tmp/restart.txt` with changing content so Passenger restarts and picks up the new build.

Because the deps are bundled into `build/`, the app runs from `build/` **alone** — there is **no
`node_modules` to upload** (uploading it over FTP is painfully slow) and **no server-side `npm install`
required**. `package.json`/`package-lock.json` are shipped only as a fallback so you *can* run `npm i`
on the server if you ever want to.

The build needs **no secrets** — all config is read at runtime from the Passenger app's environment.

### GitHub repo / environment secrets (Settings → Secrets and variables → Actions)

> The workflow job runs in the **`ByNextElection`** GitHub Environment (`environment:` in the YAML), so
> add these as **environment** secrets under that environment — or as plain repo Actions secrets. Either
> works as long as the names match.

| Secret           | Value                                                                 |
| ---------------- | --------------------------------------------------------------------- |
| `FTP_SERVER`     | The cPanel FTP host (e.g. `senaycreatives.com` or `ftp.senaycreatives.com`) |
| `FTP_USERNAME`   | The **bynextelection** (main app) FTP account username                |
| `FTP_PASSWORD`   | That account's password                                               |
| `FTP_SERVER_DIR` | *Optional.* Defaults to `./` (the FTP account's home). Set to the app's **Application Root** path if the FTP account lands somewhere else (see step 2). |

## 2. cPanel — Setup the Node app (and align the upload target)

cPanel → **Setup Node.js Application** → **Create Application**:

- **Node version:** 20+
- **Application mode:** Production
- **Application root:** _must be the same directory the deploy uploads into._ This is the single most
  common failure point — see the box below.
- **Application URL:** `bynextelection.senaycreatives.com`
- **Application startup file:** `app.js`  ← **not** `build/index.js`. We ship our own `app.js` (it
  overwrites cPanel's sample) — a tiny launcher that dynamically `import()`s the ESM server
  (`build/index.js`). LiteSpeed `require()`s the startup file, and adapter-node's `build/index.js` has a
  top-level await that `require()` can't load (`ERR_REQUIRE_ASYNC_MODULE` → 503); `app.js` has no
  top-level await, so it loads fine and boots the server via `import()`. (`.cjs` is rejected by the UI.)

> ### ⚠️ "It works! NodeJS 22.x" is showing instead of the app
> That page is the **default starter app** (`app.js`) cPanel scaffolds — Passenger is running, but it's
> running the wrong file from the wrong folder. Fix the two-folder mismatch:
>
> 1. In **Setup Node.js Application**, note the app's **Application Root** path.
> 2. In **cPanel → FTP Accounts → (the bynextelection account) → "Directory"**, note where that FTP
>    account drops files. Our deploy lands there (`server-dir: ./` = the account's home).
> 3. **Make these two paths the same.** Easiest: set the app's **Application Root** to the folder that
>    already contains the uploaded `build/`. (Alternatively, set the `FTP_SERVER_DIR` secret to the
>    Application Root path and re-run the workflow.)
> 4. Set **Application startup file** → `app.js`, then **Restart** the app.
>
> After this, the Application Root should contain: `app.js` (our launcher), `build/`, `package.json`,
> `package-lock.json`, `tmp/`.

> ### ⚠️ Do NOT keep a real `node_modules` folder in the Application Root
> CloudLinux **Node.js Selector** manages `node_modules` as a **symlink** into the app's virtual
> environment, so a *real* `node_modules` folder in the Application Root conflicts with it. This deploy
> never creates one — the workflow **excludes** `node_modules` from the FTP upload and bundles deps into
> `build/` — so you're fine by default.
>
> **One-time cleanup:** an early version of this workflow briefly tried to upload `node_modules` over
> FTP. If you ran it, a stray real `node_modules/` folder may be sitting in the Application Root —
> **delete it** in File Manager (keep `build/`, `package.json`, `package-lock.json`, `tmp/`). Leave any
> `node_modules` **symlink** that CloudLinux itself created.

> ### ⚠️ A **503 Service Unavailable** means the Node app crashed on startup
> Passenger is now pointed at the app, but the process won't boot. Check, in order:
> 1. **Startup file can be `app.js` *or* `build/index.js`** — the deploy ships a no-top-level-await
>    shim at *both* paths (the real adapter-node entry is moved to `build/index.real.js`), so lsnode's
>    `require()` succeeds either way. If you still see `…lsnode.js Requiring …build/index.js …
>    ERR_REQUIRE_ASYNC_MODULE` in `stderr.log`, you're running an **old deploy** from before the shim —
>    re-run the workflow (or re-upload `build/`) and **Restart**. (Note: cPanel rejects a `.cjs` startup
>    file, which is why the launcher is `app.js`.)
> 2. **Read the error log.** In the Node.js App screen click **"Open"** next to the log, or in **File
>    Manager** open `stderr.log` in the Application Root — the last lines show the real stack trace.
> 3. Make sure `app.js`, `build/`, and our `package.json` (which has `"type": "module"`) are all in the
>    Application Root. If a *different* `package.json` without `"type": "module"` is there, `build/index.js`
>    is parsed as CommonJS and throws on `import` — delete the stale one and redeploy.
> 4. **Restart** after any change.

## 3. Environment variables (set in the Node.js App UI → "Environment variables")

These are read at runtime via `$env/dynamic/*`:

| Variable                       | Notes                                                                       |
| ------------------------------ | --------------------------------------------------------------------------- |
| `SECRET_MONGO_URI`             | MongoDB Atlas connection string                                             |
| `LOCKET_SECRET`                | 32+ random bytes. **Set once, never change** — changing it makes every sealed locket unreadable |
| `TELEGRAM_BOT_TOKEN`           | From @BotFather (see step 7)                                                |
| `PUBLIC_TELEGRAM_BOT_USERNAME` | Your bot's @username **without** the @ — used for the "Connect Telegram" deep link |
| `TELEGRAM_WEBHOOK_SECRET`      | Random string; must match the `secret_token` you set when registering the webhook |
| `CRON_SECRET`                  | Random string guarding the reminder cron endpoint (see step 5)              |
| `PUBLIC_BASE_URL`              | `https://bynextelection.senaycreatives.com` — used for links inside reminders. **Must be the stable production domain.** |
| `ORIGIN`                       | `https://bynextelection.senaycreatives.com` — **required by adapter-node** so form POSTs / CSRF checks pass behind Passenger |

Generate secrets:
```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"
```

## 4. Dependencies — nothing to do (they're bundled into `build/`)

You do **not** run "Run NPM Install" on the server. `ssr.noExternal` bundles mongoose & friends straight
into the `build/` output, so the Application Root only needs `build/` to run. After a deploy, just
**Restart** the app if Passenger didn't auto-restart (it should, via `tmp/restart.txt`).

> **Fallback only — if the bundled build ever misbehaves** you can fall back to real `node_modules`:
> `package.json`/`package-lock.json` are already uploaded, so run the install inside the app's Node
> virtualenv. cPanel shows the exact command at the top of the Node.js App screen, e.g.
> ```bash
> source /home/<USER>/nodevenv/<approot>/22/bin/activate && cd /home/<USER>/<approot>
> npm install --omit=dev
> ```
> Run that in **cPanel → Terminal**. With this workflow you shouldn't need to.

## 5. The reminder cron (fallback / keep-awake)

The app now checks for due reminders **in-process every minute**, so a locket that unlocks messages
its creator without waiting for a daily cron. The cron endpoint is still useful as a **wake-up and
catch-up**: it starts the Node app if Passenger has idled it, and it delivers anything that came due
while the process was down.

cPanel → **Cron Jobs** → add a frequent job (e.g. every 5 minutes):

```bash
*/5 * * * * curl -s "https://bynextelection.senaycreatives.com/api/cron/send-reminders?key=YOUR_CRON_SECRET" >/dev/null
```

The endpoint requires the secret (accepted as `?key=`, `x-cron-secret`, or `Authorization: Bearer`),
so outsiders can't trigger it. It finds unlocked, Telegram-opted-in, not-yet-reminded lockets and DMs
each creator their link, stamping `reminderSentAt` so it never double-sends. The in-app scheduler and
the cron share the same atomic claim, so running both can't produce duplicate messages.

To check the scheduler without sending anything:

```bash
curl -s "https://bynextelection.senaycreatives.com/api/cron/send-reminders?key=YOUR_CRON_SECRET&dry=1"
```

It returns `{ schedulerRunning, baseUrl, telegramConfigured, mongoConfigured, lastRunAt, lastResult }`.
`baseUrl` can come from `PUBLIC_BASE_URL`/`ORIGIN`, from the origin stored on new lockets, or from the
public origin learned from incoming requests.

## 6. Redirect the `-ap` subdomain → main

Because the app is one server, its API is served at `bynextelection.senaycreatives.com/api/...`. Point
the `-ap` subdomain at the app so old/expected `…ap/...` links still resolve: in the
`bynextelectionap.senaycreatives.com` document root add an `.htaccess`:

```apache
RewriteEngine On
RewriteRule ^(.*)$ https://bynextelection.senaycreatives.com/$1 [R=301,L]
```

## 7. Telegram bot (the reminder channel)

Reminders are opt-in and delivered via a Telegram bot — no email/domain needed for them.

1. In Telegram, talk to **@BotFather** → `/newbot` → pick a name and a `@username`. Copy the **token**
   → `TELEGRAM_BOT_TOKEN`. Put the username (without `@`) in `PUBLIC_TELEGRAM_BOT_USERNAME`.
2. Choose any random `TELEGRAM_WEBHOOK_SECRET` (32+ hex chars, e.g.
   `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`).
3. **The webhook is registered automatically by CI.** Add these two as **`ByNextElection` environment
   secrets** in GitHub (Settings → Environments → ByNextElection), matching the cPanel env values:
   - `TELEGRAM_BOT_TOKEN` — the current BotFather token
   - `TELEGRAM_WEBHOOK_SECRET` — **must equal** the app's `TELEGRAM_WEBHOOK_SECRET` env var

   The deploy's **"Register Telegram webhook"** step then re-points the webhook on every push, so a token
   rotation can never silently break the Connect flow — just update the GitHub secret (and the cPanel env)
   to the new token and push. To register manually instead (one-off):

   ```bash
   curl "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook?url=https://bynextelection.senaycreatives.com/api/telegram/webhook&secret_token=$TELEGRAM_WEBHOOK_SECRET"
   ```

   > After rotating the token in @BotFather, update **three** places to the new token: the cPanel
   > `TELEGRAM_BOT_TOKEN` env (Restart), and the GitHub `TELEGRAM_BOT_TOKEN` secret (so CI re-registers).
   > The `TELEGRAM_WEBHOOK_SECRET` stays the same across token rotations.

How it works: after sealing, the user taps **Connect Telegram**, which opens
`t.me/<bot>?start=<token>`. Pressing **Start** sends `/start <token>` to the bot; the webhook stamps
their chat id onto that locket and replies with the locket link plus the exact unlock date/time.
Pressing Start is what *authorises the bot to DM them* — without it, Telegram blocks the message.
When the locket unlocks, the in-app scheduler (and the cron fallback) sends the reminder link.

> Until `TELEGRAM_BOT_TOKEN` is set, the app logs reminders instead of sending — fine for a first
> smoke test. The webhook only works on a public HTTPS URL (i.e. after deploy), not on localhost.

## 8. MongoDB Atlas

- **Network Access → allow `0.0.0.0/0`** (or your cPanel server's outbound IP if it's static). A
  narrow allowlist will block connections.
- The connection is cached on `globalThis` (`src/lib/db.ts`) so concurrent requests don't exhaust
  your Atlas connection limit. On the free M0 tier (500 conns) keep an eye on it under load.

## 9. Longevity — making the 5-year promise real

For a capsule that must survive 5 years, watch these, roughly in order of risk:

- **MongoDB Atlas free tier (M0):** the real weak link. Free clusters can be **paused after inactivity
  and eventually deleted**. The daily cron keeps it active, but free data isn't *guaranteed* for 5 years —
  plan to move to a cheap paid tier, or take periodic backups.
- **`LOCKET_SECRET`:** lose it or change it and **every locket becomes permanently unreadable**. Back it
  up in a password manager, separate from the code.
- **Accounts must outlive the capsule:** the cPanel hosting, the MongoDB cluster, and the Telegram bot
  (don't delete it in BotFather, don't let the token be revoked) all need to still exist in 5 years.
- **Domain:** register `senaycreatives.com` **multi-year up front** with auto-renew so it can't lapse.

## Post-deploy smoke test

1. Open `/`, seal a locket → you get a `/l/<token>` link with a future unlock date.
2. Open the link → countdown renders; `GET /api/lockets/<token>` returns `locked: true` with **no**
   `message`.
3. Tap **Connect Telegram** → press Start in the bot → you should get a "Connected" reply. Check the
   locket now has a `telegramChatId`.
4. Confirm `https://bynextelectionap.senaycreatives.com/` 301-redirects to the main domain.
5. Manually hit the cron URL with the secret and confirm it returns JSON `{ due, sent, failed }`.
6. (Optional) Temporarily lower `LOCK_YEARS` in `src/lib/utils/duration.ts`, redeploy, and confirm the
   locket reveals + the cron sends the Telegram reminder and sets `reminderSentAt`. Revert after.
