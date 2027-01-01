# Troubleshooting

Work through the section that matches the symptom. Never "fix" a problem
by pasting secrets into the repo/frontend, widening `ALLOWED_ORIGIN` to
`*`, or bypassing the approval queue — those create worse problems.

## Dashboard loads, but every action fails / spinner forever

Most likely CORS or a wrong API URL.

- Check `WORKER_API_URL` in `frontend/assets/js/config.js` is the deployed Worker
  URL (step 3 of [DEPLOYMENT.md](DEPLOYMENT.md)), then push to `main`
  and wait for the Pages workflow to finish.
- Check the Worker secret `ALLOWED_ORIGIN` is exactly your Pages origin,
  e.g. `https://YOUR-USERNAME.github.io` — no path, no trailing slash,
  `https` not `http`. Re-set it with
  `npx wrangler secret put ALLOWED_ORIGIN` from `worker/`.
- Open the browser console: a CORS error names the origin the browser
  sent — compare it character for character with `ALLOWED_ORIGIN`.

## GitHub Pages workflow fails or site 404s

- **Settings → Pages → Source** must be **GitHub Actions** (one-time).
  If it is set to a branch, the workflow's deployment will not be what
  is served.
- Free Pages requires a **public** repository. A private repo on a free
  plan cannot publish Pages.
- Check the **Actions** tab run for "Deploy frontend to GitHub Pages":
  the failing step (upload vs deploy) tells you whether `frontend/`
  was missing/empty or Pages was not enabled yet. The first run can
  fail if Pages was enabled after the push — re-run the workflow.
- The site URL is `https://YOUR-USERNAME.github.io/aivora-autopilot/`
  (with the repo name as the path). The bare
  `https://YOUR-USERNAME.github.io/` is a different site.

## Worker deploy workflow fails immediately

Expected until repository secrets exist. The manual workflow
(`.github/workflows/worker.yml`) requires `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` under **Settings → Secrets and variables →
Actions**, and fails early with a clear message without them. Either
add the secrets or deploy locally with `npx wrangler deploy` from
`worker/`. The workflow only ever runs when triggered manually — it
will not deploy on push, by design.

## `wrangler` errors: not logged in / wrong account / D1 not found

- `npx wrangler login`, then `npx wrangler whoami` to confirm the
  account.
- D1 "not found" usually means the `database_id`/name in
  `worker/wrangler.toml` does not match the database you created, or
  migrations were applied without `--remote` (local DB only). Re-run:
  `npx wrangler d1 migrations apply aivora-autopilot --remote`.
- Missing table errors after an update mean new migrations were not
  applied to the remote database before deploying the new Worker.

## Meta OAuth: "URL blocked" / redirect_uri mismatch

The redirect URI must match **exactly** in three places:

1. Meta app → Facebook Login → Settings → Valid OAuth Redirect URIs.
2. Worker secret `META_REDIRECT_URI`.
3. Reality: `https://<your-worker-host>/api/meta/oauth/callback`.

Check for a trailing slash, `http` vs `https`, an old Worker subdomain,
or a custom domain added in one place only. Fix, then retry the connect
flow from the dashboard.

## Instagram account does not appear / cannot publish to Instagram

- The Instagram account must be **professional** (Business/Creator), not
  personal.
- It must be **linked to the Facebook Page** you selected during OAuth.
  Link it in Page Settings → Linked accounts, then reconnect.
- Confirm you granted `instagram_basic` and
  `instagram_content_publish` during OAuth; if you declined, reconnect
  and grant them.
- In development mode / before App Review, Instagram features may only
  work for accounts with a role on the app. See
  [META_SETUP.md](META_SETUP.md) on review and business verification —
  there is no workaround, only completing review.

## Publishing worked, then stopped / "token expired" errors

Meta tokens expire and get revoked (password changes, permission
removal, security checkpoints). The dashboard should show a reconnect
prompt; run the Meta OAuth connect flow again. Also check:

- `TOKEN_ENCRYPTION_KEY` was not changed — if it was, stored tokens are
  undecryptable and reconnecting is mandatory.
- The Page/Instagram account was not restricted by Meta (check Account
  Quality in Meta Business Suite).
- The app was not switched back to development mode or had permissions
  removed in review.

Posts that failed are **not** marked published. Check the queue/logs for
the real error before retrying, so you do not double-post — publishing
is idempotent per scheduled item, but a manually re-created copy is a
new item.

## Scheduled posts are not going out

- Is autopilot **paused** in the dashboard? Paused blocks the scheduler
  by design.
- Is the item actually **due**? Times are shown in **Africa/Lagos**;
  Worker cron runs in UTC (Lagos is UTC+1). An item scheduled for
  19:00 Lagos is due at 18:00 UTC.
- APPROVAL-class items (promotion/pricing/discount/sensitive/uncertain)
  never publish until you approve them — check the approval queue.
  This is the product working as intended, not a bug.
- Confirm the Cron Trigger exists: Cloudflare dashboard → your Worker →
  Settings → Triggers. If missing, redeploy the Worker.
- Check Worker logs (`npx wrangler tail` from `worker/`) around the due
  time for the eligibility/retry reason.

## A post went out twice (or you fear it will)

- Each scheduled item carries a deterministic idempotency key, so cron
  retries of the same item should not double-publish.
- A duplicate usually means two separate items existed (e.g. you
  created a copy after a failure). Check the queue before re-creating.
- If Meta accepted a post but the response was lost, verify on the
  Page/Instagram itself before retrying manually.

## AI generation fails or returns nothing

- Check `AI_API_KEY` is set (`npx wrangler secret list` shows names
  only) and the provider account has quota/balance.
- Provider rate limits surface as generation failures — wait and retry;
  do not hammer the provider.
- If no provider is configured, the dashboard must label output as
  template/fallback content. It must never present fallback text as AI
  output, and fallback content still goes through AUTO/APPROVAL
  classification.

## Stats show zero / "unavailable"

That may be the truth: a new Page genuinely has zero, and insights need
`read_insights` (and sometimes App Review) before Meta returns numbers.
The dashboard shows real values or "unavailable" — never invented
numbers. If you believe stats exist, reconnect and confirm
`pages_read_engagement` and `read_insights` were granted.

## Tests fail locally

```bash
node --test "tests/*.test.mjs"
```

- Import errors naming `worker/src/...` mean the backend module has not
  landed yet or moved — the tests encode the agreed contract paths
  (`worker/src/publishing/classify.js`,
  `worker/src/scheduler/eligibility.js`,
  `worker/src/ai/repetition.js`). Fix the path/exports, not the test's
  expectations, unless the contract itself changed.
- A classification failure (e.g. a discount caption classified AUTO) is
  a real safety bug: promotions/pricing must always require approval.
  Do not weaken the test to make it pass.

## Media upload / image generation says "not configured"

- `media_storage_not_configured` — `SUPABASE_URL` is blank in
  `worker/wrangler.toml` (redeploy after editing) or the
  `SUPABASE_SERVICE_ROLE_KEY` Worker secret is missing. See
  [SUPABASE_SETUP.md](SUPABASE_SETUP.md).
- `ai_image_model_not_configured` — set an image model in
  Settings → AI provider, or the `AI_IMAGE_MODEL` Worker variable.
- A post stuck on **VIDEO REQUIRED** is working as designed: upload your
  video from the post card, Create page, or Media Library. It cannot be
  approved or published until you supply the video.
