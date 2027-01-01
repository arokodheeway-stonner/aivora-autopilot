# AIVORA AUTOPILOT — Build Report

Built locally at `~/workspace/projects/aivora-autopilot/`. Nothing pushed, deployed,
or published; no real credentials used. 35 files (incl. this report), ~5,800 lines
of code/SQL/docs.

## File tree

```
frontend/            index.html + assets/css/app.css + assets/js/{config,api,app}.js
worker/              wrangler.toml, package.json, src/{index,db,http,crypto}.js,
                     src/auth/, src/ai/, src/meta/, src/publishing/classify.js,
                     src/scheduler/{eligibility,run}.js, src/analytics/, test/
database/            migrations/0001_init.sql, schema.sql (identical)
.github/workflows/   pages.yml (auto on push to main), worker.yml (manual only)
docs/                INSTALLATION, META_SETUP, CLOUDFLARE_SETUP, DEPLOYMENT, TROUBLESHOOTING
tests/               classify / eligibility / repetition (node:test)
README.md, .env.example, .gitignore
```

## Implemented per brief section

- **§3 Design** — Glassmorphism SPA in exact palette (#FFF8F0/#159EAA/#E58B73/
  #49364A/#F2D58A), no black-dominant background, desktop sidebar, mobile bottom
  nav, hash routing, XSS-escaped rendering, Africa/Lagos default timezone.
- **§4 Auth** — Single owner, no registration. First-run setup guarded by
  `SETUP_TOKEN` secret; PBKDF2-SHA256 (120k) password hashing, session tokens
  SHA-256-hashed in D1, CSRF token required on mutations, 5-fail/15-min login
  lockout, session expiry, logout, password change.
- **§5 Dashboard** — Real DB counts (published today, pending approval,
  scheduled, failed), autopilot + FB/IG status, upcoming, recent activity,
  pause/resume (pausing never deletes scheduled content). Missing values show
  "Unavailable", never invented.
- **§6 Meta** — OAuth dialog + state nonce (hashed, 10-min expiry), code and
  long-lived token exchange, Page list/selection, Instagram professional
  account discovery via Page, token expiry, disconnect (wipes token). Tokens
  AES-GCM encrypted with `TOKEN_ENCRYPTION_KEY`, never plaintext, never
  returned to the frontend. Permissions documented in docs/META_SETUP.md with
  App Review / business-verification honesty.
- **§7–8 AI** — Modular OpenAI-compatible provider (configurable base URL,
  model, encrypted key or `AI_API_KEY` secret), connection test, caption/
  hashtag generation with brand voice, regeneration, manual editing,
  repetition detection against previous content. Unconfigured → clear
  `ai_not_configured` 503, never fake content. No trend/news claims.
- **§9 Media** — Public-URL registration (works free today) + optional R2
  upload binding; without R2 the upload endpoint returns an honest 501.
  No image-generation claims.
- **§10 Hybrid engine** — Classification: Category A (education/tutorial/
  tools/creator/motivation) auto; Category B (promotion/pricing/discounts/
  announcements/sensitive/uncertain claims, keyword-detected incl. ₦/prices)
  requires approval; unknown category → approval. Category modes customisable
  in Settings. All 9 statuses, approval queue with approve/reject/edit/
  schedule/cancel, approval history. Approval gating is absolute in the
  scheduler and publish-now (403 until approved). Manual publish-now of an
  AUTO draft is treated as the owner's explicit approval; APPROVAL-class
  drafts cannot be published until approved.
- **§11 Scheduler** — Cron every 5 min in the Worker (no Codespace/browser
  needed): due-queue scan, autopilot pause check, approval re-check, atomic
  claim to PUBLISHING (duplicate prevention), per-platform publish with
  published-posts skip, PUBLISHED only when Meta returns post IDs, retries
  max 3 with exponential backoff, API responses/errors logged.
- **§12 Calendar** — Day/week/month views, status colours, preview + actions,
  schedule/reschedule/cancel, FB/IG/both selection.
- **§13 Assistant** — Natural instructions → stored agent tasks: prepare N
  posts (drafts; promotional forced to PENDING_APPROVAL), pause/resume,
  approvals count, real-data report; publish requests refused pending approval.
- **§14 Analytics** — Meta insights sync to snapshots; reach/impressions/
  engagement/likes/comments/shares/followers where the API returns them,
  nulls + labelled unavailable list otherwise; best/recent posts; no fabricated
  metrics.
- **§15 Comments** — Sync/fetch where permissions allow, categorisation,
  AI-suggested replies, sending only on explicit owner approval.
- **§16 Notifications** — Internal centre: published/failed/approval/expiry/
  errors, mark read / read-all, unread badge.
- **§17 Database** — D1 migration, 17 tables (owner settings, sessions, social
  accounts, AI config, categories, content, publishing queue, published posts,
  approval history, automation logs, analytics snapshots, notifications, agent
  tasks, media, OAuth states, login attempts, social comments), indexes, FKs,
  CHECK constraints, seeded categories (5 AUTO / 3 APPROVAL) + Africa/Lagos.
- **§18 API** — Organised Worker routes for all areas; CORS locked to
  `ALLOWED_ORIGIN`, auth + CSRF middleware, validation, JSON errors, proper
  status codes, no secrets in responses.
- **§19–21 Repo/deploy** — Structure as briefed; Pages workflow deploys
  `frontend/`; Worker workflow is manual-dispatch and fails without Cloudflare
  secrets; wrangler.toml with D1 binding + cron; free-tier limits documented.

## Test results (run locally, all passing)

- `node --check` on every JS/MJS file (frontend, worker, tests): **pass**.
- Contract unit tests `node --test "tests/*.test.mjs"`: **25/25 pass**
  (classification incl. pricing/uncertain-claim/custom override, status
  transitions, scheduler eligibility incl. pause/future/unapproved blocks,
  idempotency, retry backoff, repetition detection).
- Worker unit tests `node --test "test/*.test.js"`: **6/6 pass**.
- In-memory D1-adapter smoke test of the Worker fetch handler (backend agent):
  setup 403→201→409, 401 unauthenticated, 403 missing CSRF, pricing content
  classified APPROVAL and publish blocked until approved, AI 503 honest,
  media upload 501 honest, analytics nulls, settings never leak key, login
  lockout 429, CORS origin-locked.
- SQL: migration applied twice (idempotent) to SQLite — 17 tables, category
  seed 8, timezone Africa/Lagos, FK check clean, no plaintext token columns.
- Frontend served locally: `/`, CSS and all JS returned HTTP 200.
- Secret scan of the tree: no keys/tokens found.

## Still requires the owner's manual configuration

1. **GitHub**: create the `aivora-autopilot` repo (free GitHub Pages needs a
   public repo — frontend only; secrets stay in Cloudflare), push, enable
   Settings → Pages → GitHub Actions.
2. **Cloudflare** (free account): `wrangler d1 create`, put the database ID in
   `worker/wrangler.toml`, apply migrations, set secrets (`SETUP_TOKEN`,
   `TOKEN_ENCRYPTION_KEY`, `META_APP_ID`, `META_APP_SECRET`,
   `META_REDIRECT_URI`, optional `AI_API_KEY`), set `ALLOWED_ORIGIN` to the
   Pages URL, deploy the Worker, then set `WORKER_API_URL` in
   `frontend/assets/js/config.js` (or via the in-app Settings override).
3. **Meta**: create a Meta developer app, add Facebook Login + Instagram
   products, set the OAuth redirect URI to the Worker's
   `/api/meta/oauth/callback`; App Review/business verification likely needed
   before the permissions work beyond the owner's own accounts (development
   mode works for the app owner's Page/IG). Instagram must be a professional
   account linked to the Facebook Page.
4. **AI provider**: an OpenAI-compatible API key (entered in Settings,
   stored encrypted) — until then AI features show a configuration message.
5. Optional: Cloudflare R2 bucket for direct media uploads (URL registration
   works without it).

## Known limitations

- Meta and AI paths are implemented against the official APIs but could not be
  tested against live accounts (no credentials, per instructions); first live
  connection may surface permission/App-Review requirements.
- Instagram video publishing uses the container flow and is subject to Meta's
  media requirements and processing times; some metrics (e.g. impressions)
  depend on granted permissions and are labelled unavailable when absent.
- Calendar day grouping uses browser-local day boundaries while times display
  in the configured timezone — fine for an Africa/Lagos owner; near-midnight
  scheduling in other timezones may group a post on the adjacent day.
- Free-tier limits (Workers/D1/Pages) apply; documented in
  docs/CLOUDFLARE_SETUP.md.
