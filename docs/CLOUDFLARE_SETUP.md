# Cloudflare setup (Worker + D1)

The backend is a Cloudflare Worker with a D1 (SQLite) database. The
frontend is **not** on Cloudflare — it is on GitHub Pages (free). Run
all commands below from the `worker/` directory unless stated otherwise.

## 1. Log in

```bash
cd worker
npx wrangler login
```

This opens a browser to authorise Wrangler on your Cloudflare account.
Verify with:

```bash
npx wrangler whoami
```

## 2. D1 database (already created)

The production D1 database `aivora-autopilot` already exists in the
owner's Cloudflare account, and its `database_id`
(`32384f4a-bc43-4855-a8cd-2b66ebc2dd57`) is already set in
`worker/wrangler.toml` with binding `DB`. The ID is an identifier, not
a secret. Do not create a second database. (For a fresh account only:
`npx wrangler d1 create aivora-autopilot`, then put the printed ID in
`worker/wrangler.toml`.)

## 3. Apply migrations

```bash
cd worker
npx wrangler d1 migrations apply aivora-autopilot --remote
```

Use `--remote` for the real (deployed) database; without it Wrangler
targets the local development database. Migration files live in
`database/migrations/` at the repo root (`worker/wrangler.toml` points
Wrangler there via `migrations_dir`). Re-run this after pulling new
migrations, before deploying a Worker version that needs them.

## 4. Generate the two owner secrets

Generate long random values locally. For example, on Linux/macOS:

```bash
openssl rand -base64 48    # use one output for TOKEN_ENCRYPTION_KEY
openssl rand -base64 32    # use a different output for SETUP_TOKEN
```

- `TOKEN_ENCRYPTION_KEY` encrypts stored Meta access tokens at rest.
  **Keep a private backup.** If you change or lose it, previously stored
  tokens can no longer be decrypted and you will have to reconnect
  Facebook/Instagram via OAuth.
- `SETUP_TOKEN` is what you type into the dashboard on first run to
  claim/setup the single-owner account. Treat it like a password and
  store it in your password manager.

Never paste either value into chat, a commit, or a screenshot.

## 5. Set Worker secrets

Set each secret with `wrangler secret put` (it prompts for the value;
the value is not echoed into your shell history or the repo):

```bash
npx wrangler secret put SETUP_TOKEN
npx wrangler secret put TOKEN_ENCRYPTION_KEY
npx wrangler secret put META_APP_ID
npx wrangler secret put META_APP_SECRET
npx wrangler secret put META_REDIRECT_URI
npx wrangler secret put AI_API_KEY   # optional
```

| Secret | Value |
| --- | --- |
| `SETUP_TOKEN` | Generated in step 4. |
| `TOKEN_ENCRYPTION_KEY` | Generated in step 4. Back it up privately. |
| `META_APP_ID` | Meta app ID (see [META_SETUP.md](META_SETUP.md)). |
| `META_APP_SECRET` | Meta app secret. |
| `META_REDIRECT_URI` | `https://<your-worker-host>/api/meta/oauth/callback` — must match the Meta app's Valid OAuth Redirect URI exactly. You may need to deploy once first (step 6) to learn the Worker host, then set this and redeploy. |
| `AI_API_KEY` | Optional. API key for the configured AI provider (can also be saved encrypted in dashboard Settings). |

`ALLOWED_ORIGIN` is **not** a secret: it is already set in
`worker/wrangler.toml` under `[vars]` to
`https://arokodheeway-stonner.github.io` (the GitHub Pages origin,
no path, no trailing slash). Do not also set it as a secret.

List what is set (names only, values are never shown again):

```bash
npx wrangler secret list
```

## 6. Deploy the Worker

```bash
cd worker
npx wrangler deploy
```

### Deploying from the Cloudflare dashboard (Git integration, phone-friendly)

If you are on Cloudflare's "deploy from Git" screen for this
repository, use exactly these settings — the Worker config is **not**
at the repository root:

| Setting | Value |
| --- | --- |
| Root directory / working directory | `worker` |
| Build command | *(leave empty — no build step)* |
| Deploy command | `npx wrangler deploy` |

With the root directory set to `worker`, Wrangler finds
`worker/wrangler.toml` and `worker/package.json`. Deploying from the
repository root would miss the Worker configuration.

Note the deployed URL (e.g. `https://<worker-name>.<subdomain>.workers.dev`).
That host is what goes into `META_REDIRECT_URI`, the Meta app's redirect
URI, and `WORKER_API_URL` in `frontend/assets/js/config.js`.

Alternatively, deploy from GitHub: the **"Deploy Cloudflare Worker
(manual)"** workflow (`.github/workflows/worker.yml`) runs only when you
trigger it manually and requires the `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` repository secrets. Without those secrets it
fails immediately — by design. Runtime secrets from step 5 persist
across deploys either way.

## 7. Cron Trigger (scheduler)

Scheduled publishing is driven by a Cron Trigger declared in
`worker/wrangler.toml` (a `[triggers]` section with `crons = [...]`,
configured to run every 5 minutes). It is applied on `wrangler deploy`
— there is nothing separate to enable, but verify after deploying:

- Cloudflare dashboard → Workers & Pages → your Worker → Settings →
  Triggers: the cron schedule should be listed.
- Cron times are in **UTC**. The dashboard schedules and displays in
  **Africa/Lagos** (UTC+1, no daylight saving); the Worker converts.
  When reading logs, remember the offset.

The cron handler only publishes items that are due, eligible, and —
for APPROVAL-class content — approved by you. Pausing autopilot in the
dashboard stops scheduled publishing; it does not delete anything.

## 8. Optional: R2 for media

If/when media uploads outgrow passing URLs to Meta, Cloudflare R2 can
store images/video for publishing. It is **optional** and not required
for the first deployment:

```bash
npx wrangler r2 bucket create aivora-autopilot-media
```

Then add the R2 binding to `worker/wrangler.toml` and redeploy. R2 has
its own free allowance and then usage pricing — check current pricing
before enabling it, and do not make the bucket public unless you
understand exactly what that exposes.

## Free-tier limits (check current values)

This project is designed to fit free tiers, but limits change. As of
writing, roughly:

- **Workers free:** about 100,000 requests/day.
- **D1 free:** about 5 GB storage and about 5 million rows read/day
  (plus a smaller daily rows-written allowance).
- **GitHub Pages:** free for public repositories (with fair-use
  bandwidth/site-size limits).

These are approximations from memory of the published tiers, **not a
guarantee** — always check the current limits on Cloudflare's and
GitHub's pricing pages before relying on them. For a single owner
publishing a handful of posts a day, normal use sits far below these
ceilings; a runaway cron or retry loop is the realistic way to hit
them, which is why retries back off and publishing is idempotent.

## Safety checklist

- No secret values in the repo, frontend, or chat — only in
  `wrangler secret put`, GitHub Actions secrets, or your password
  manager.
- `ALLOWED_ORIGIN` set to exactly your Pages origin (not `*`).
- `TOKEN_ENCRYPTION_KEY` backed up privately.
- Migrations applied with `--remote` before deploying code that needs
  them.
