# AIVORA AUTOPILOT

A private, single-owner AI social media automation platform for the AIVORA
Facebook Page and Instagram professional account.

It plans, drafts, schedules, and publishes routine educational content
automatically, while anything promotional, pricing-related, sensitive, or
uncertain is held for the owner's approval first. That hybrid rule is the
core of the product and is never bypassed.

## Brand

| Token | Hex |
| --- | --- |
| Warm Cream | `#FFF8F0` |
| Ocean Teal | `#159EAA` |
| Soft Coral | `#E58B73` |
| Deep Plum | `#49364A` |
| Butter Gold | `#F2D58A` |

Default timezone for scheduling and display: **Africa/Lagos**.

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│  Owner's browser / phone                                        │
│                                                                 │
│  GitHub Pages (frontend/)                                       │
│  Static glassmorphism dashboard, mobile bottom navigation.      │
│  No secrets in the frontend — it only talks to the Worker API.  │
└──────────────────────────────┬──────────────────────────────────┘
                               │ HTTPS (JSON API)
                               ▼
┌─────────────────────────────────────────────────────────────────┐
│  Cloudflare Worker (worker/)                                    │
│  - Auth / first-run setup (SETUP_TOKEN)                         │
│  - Meta OAuth callback: /api/meta/oauth/callback                │
│  - Content planning, classification, approval queue             │
│  - Scheduler (Cron Trigger) + publishing                        │
│  - Modular AI provider (caption / idea generation)              │
│  Secrets live here only (wrangler secret), never in the repo.   │
└───────┬──────────────────┬──────────────────┬───────────────────┘
        │                  │                  │
        ▼                  ▼                  ▼
┌───────────────┐  ┌────────────────┐  ┌─────────────────────────┐
│ Cloudflare D1 │  │ Meta Graph API │  │ AI provider API         │
│ (SQLite)      │  │ Facebook Page  │  │ (key in Worker secret)  │
│ content,      │  │ + Instagram    │  │                         │
│ schedule,     │  │ professional   │  │                         │
│ tokens        │  │ account        │  │                         │
│ (encrypted),  │  │                │  │                         │
│ logs          │  │                │  │                         │
└───────────────┘  └────────────────┘  └─────────────────────────┘
```

Publishing flow:

```
idea / draft
   │
   ▼
classify ── routine educational ──────────────► AUTO ──► scheduled ──► published
   │
   └── promotion / pricing / discount /
       sensitive / uncertain claim ───────────► APPROVAL ──► owner approves
                                                              │
                                                              ▼
                                                         scheduled ──► published
```

## Repository structure

```
aivora-autopilot/
├── frontend/                  # Static site deployed to GitHub Pages
│   ├── index.html
│   └── assets/
│       ├── css/
│       └── js/
│           └── config.js      # WORKER_API_URL (public, not a secret)
├── database/
│   └── migrations/            # D1 SQL migrations (applied via Wrangler)
├── worker/                    # Cloudflare Worker backend
│   ├── wrangler.toml
│   └── src/
│       ├── publishing/        # classification + status transitions
│       ├── scheduler/         # eligibility, retry, idempotency
│       └── ai/                # AI provider + repetition detection
├── docs/                      # Setup and operations guides (see below)
├── tests/                     # node:test contract tests for pure modules
├── .github/workflows/
│   ├── pages.yml              # Deploy frontend/ to GitHub Pages
│   └── worker.yml             # Manually deploy the Worker (dispatch only)
├── .env.example               # Secret/variable NAMES only — never values
└── README.md
```

> Free GitHub Pages requires a **public** repository. That is safe here only
> because the frontend contains no secrets: every credential lives in
> Cloudflare Worker secrets or GitHub Actions secrets. Never commit a token,
> key, or `.env` file — see `.gitignore`.

## Quick start

Full walkthrough: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). In short:

1. **Cloudflare** — create the D1 database, apply migrations, set Worker
   secrets, deploy the Worker. See
   [docs/CLOUDFLARE_SETUP.md](docs/CLOUDFLARE_SETUP.md).
2. **Meta** — create a Meta app, add the Facebook Login / Instagram
   products, set the OAuth redirect URI to
   `https://<your-worker>/api/meta/oauth/callback`. See
   [docs/META_SETUP.md](docs/META_SETUP.md).
3. **Frontend** — set `WORKER_API_URL` in `frontend/assets/js/config.js` to your
   deployed Worker URL, set the Worker's `ALLOWED_ORIGIN` to your Pages
   origin, then enable **Settings → Pages → Source: GitHub Actions** and
   push to `main`. The site will be at
   `https://YOUR-USERNAME.github.io/aivora-autopilot/`.
4. **Media storage** — create the private Supabase Storage bucket
   `aivora-media`, set `SUPABASE_URL` in `worker/wrangler.toml` and the
   `SUPABASE_SERVICE_ROLE_KEY` Worker secret. Autopilot generates
   **images only**; videos are always uploaded by you (VIDEO REQUIRED
   posts cannot publish without your video). See
   [docs/SUPABASE_SETUP.md](docs/SUPABASE_SETUP.md).
5. **First run** — open the dashboard, complete setup with your
   `SETUP_TOKEN`, then connect Facebook/Instagram via Meta OAuth.

Local checks (no deployment, no secrets needed):

```bash
node --test "tests/*.test.mjs"
```

## Documentation

- [docs/INSTALLATION.md](docs/INSTALLATION.md) — prerequisites and local setup
- [docs/META_SETUP.md](docs/META_SETUP.md) — Meta app, permissions, review
- [docs/CLOUDFLARE_SETUP.md](docs/CLOUDFLARE_SETUP.md) — D1, secrets, cron
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — end-to-end deploy order
- [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) — common failures

## Honesty notes

- **No fake stats, content, or publishing.** Every number shown comes from
  the real Meta Graph API or the local D1 database. If a value is unknown,
  the UI says so instead of inventing one. Nothing is marked "published"
  unless Meta actually accepted it.
- **No fake AI.** Captions/ideas are generated by the configured AI
  provider, or clearly labelled as templates/fallbacks when no provider is
  configured. Generated content still passes through the same
  AUTO/APPROVAL classification as hand-written content.
- **Approval is never bypassed.** Promotions, pricing, discounts,
  sensitive topics, and uncertain claims always wait for the owner, even
  when autopilot is on.
- **Meta review may be required.** Publishing to a Facebook Page and
  Instagram professional account via the Graph API uses permissions that
  can require Meta App Review and business verification before they work
  for accounts beyond the app's own roles/testers. In development mode the
  app only works for people with a role on the app. See
  [docs/META_SETUP.md](docs/META_SETUP.md) — plan for review time; there is
  no shortcut around it.
- **Free-tier first.** GitHub Pages, Cloudflare Workers, and D1 all have
  free tiers that this project is designed to fit inside (see
  [docs/CLOUDFLARE_SETUP.md](docs/CLOUDFLARE_SETUP.md)). Free tiers have
  real limits — check the current limits before relying on them, and
  expect to upgrade if volume outgrows them.
- **Single owner.** This is a private tool for one owner and their own
  Page/account, not a multi-tenant SaaS. Do not hand the setup token or
  dashboard access to anyone else.
