# Installation

AIVORA AUTOPILOT is a private, single-owner tool. There is nothing to
install for end users — the dashboard is a static site on GitHub Pages
and the backend is a Cloudflare Worker. This guide covers what the owner
needs before deploying, and how to run the checks locally.

Brand palette used throughout the UI: Warm Cream `#FFF8F0`, Ocean Teal
`#159EAA`, Soft Coral `#E58B73`, Deep Plum `#49364A`, Butter Gold
`#F2D58A`. Default timezone: **Africa/Lagos**.

## Prerequisites

Accounts (all have free tiers this project is designed to fit):

1. **GitHub account** — hosts the repo and the frontend on GitHub Pages.
   Free GitHub Pages needs a **public** repository. That is only safe
   because no secret is ever committed: credentials live in Cloudflare
   Worker secrets and GitHub Actions secrets.
2. **Cloudflare account** — runs the Worker backend and the D1 database.
3. **Meta developer account** — a Meta app connected to your Facebook
   Page and Instagram professional account (see
   [META_SETUP.md](META_SETUP.md)). The Instagram account must be a
   professional (Business/Creator) account linked to the Facebook Page.
4. **AI provider account/key** — for caption/idea generation. The key is
   stored as a Worker secret (`AI_API_KEY`), never in the repo.

Tools on your computer (only needed for setup/deploy steps you run
yourself):

- **Node.js 20+** and npm — for Wrangler and for running the tests.
- **Wrangler** (Cloudflare CLI) — no global install required; every
  command in these docs uses `npx wrangler ...` from the `worker/`
  directory.
- **Git** — to push to GitHub.

## Get the code

```bash
git clone https://github.com/YOUR-USERNAME/aivora-autopilot.git
cd aivora-autopilot
```

## Configuration at a glance

Secret/variable **names** are listed in [`.env.example`](../.env.example).
That file never contains values. Real values live in exactly three
places:

| Where | What |
| --- | --- |
| Cloudflare Worker secrets (`wrangler secret put`) | `SETUP_TOKEN`, `TOKEN_ENCRYPTION_KEY`, `META_APP_ID`, `META_APP_SECRET`, `META_REDIRECT_URI`, `AI_API_KEY`, `ALLOWED_ORIGIN` |
| GitHub Actions secrets | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` (only for the manual Worker deploy workflow) |
| `frontend/assets/js/config.js` (public, committed) | `WORKER_API_URL` — the deployed Worker's URL. A URL is not a secret. |

Never paste a real secret into chat, a commit, an issue, or the frontend.

## Run the tests locally

The pure logic (content classification, status transitions, scheduler
eligibility/retry/idempotency, repetition detection) is covered by
`node:test` contract tests. No dependencies, no secrets, no network:

```bash
node --test "tests/*.test.mjs"
```

## Local development (optional)

```bash
cd worker
npx wrangler dev        # local Worker; uses worker/.dev.vars for secrets
```

- Put local-only secret values in `worker/.dev.vars` (gitignored — see
  `.gitignore`). Use throwaway values locally, not production ones.
- Serve `frontend/` with any static file server and point
  `WORKER_API_URL` in `frontend/assets/js/config.js` at the local Worker URL while
  developing. Remember to set it back to the deployed Worker URL before
  pushing to `main`, because pushing `main` deploys GitHub Pages.
- Meta OAuth will not complete against `localhost` unless that exact
  redirect URI is registered in the Meta app; production uses
  `https://<your-worker-host>/api/meta/oauth/callback`.

## Next steps

Follow [DEPLOYMENT.md](DEPLOYMENT.md) for the full order of operations:
D1 → secrets → Worker → frontend config → GitHub Pages → first-run setup.
