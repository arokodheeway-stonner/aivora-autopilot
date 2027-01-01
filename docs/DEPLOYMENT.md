# Deployment

End-to-end order of operations. Do them in this order — each step
depends on values produced by the previous one. Details live in
[CLOUDFLARE_SETUP.md](CLOUDFLARE_SETUP.md) and
[META_SETUP.md](META_SETUP.md).

```
1. D1 database ─► 2. Worker secrets ─► 3. Deploy Worker ─► 4. Wire config
                                                              (config.js +
                                                               ALLOWED_ORIGIN)
        ─► 5. Meta app redirect URI ─► 6. GitHub Pages ─► 7. First-run setup
```

## 1. Create the D1 database and apply migrations

```bash
cd worker
npx wrangler login
npx wrangler d1 create aivora-autopilot
# put the printed database_id into the D1 binding in worker/wrangler.toml
npx wrangler d1 migrations apply aivora-autopilot --remote
```

## 2. Set Worker secrets

Generate `SETUP_TOKEN` and `TOKEN_ENCRYPTION_KEY` (see
[CLOUDFLARE_SETUP.md](CLOUDFLARE_SETUP.md) step 4), then:

```bash
npx wrangler secret put SETUP_TOKEN
npx wrangler secret put TOKEN_ENCRYPTION_KEY
npx wrangler secret put META_APP_ID
npx wrangler secret put META_APP_SECRET
npx wrangler secret put AI_API_KEY
```

`META_REDIRECT_URI` and `ALLOWED_ORIGIN` need URLs from steps 3 and 6,
so they are set in step 4 — unless you already know both URLs, in which
case set all seven now.

## 3. Deploy the Worker

```bash
npx wrangler deploy
```

Record the deployed Worker URL, e.g.
`https://<worker-name>.<subdomain>.workers.dev`. Confirm the Cron
Trigger is listed under the Worker's Settings → Triggers in the
Cloudflare dashboard.

(Alternative: trigger the manual **"Deploy Cloudflare Worker (manual)"**
GitHub Actions workflow. It needs the `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` repository secrets and fails without them. It
never runs automatically on push.)

## 4. Wire the frontend and CORS config

1. In `frontend/assets/js/config.js`, set `WORKER_API_URL` to the deployed Worker
   URL from step 3. This is a public URL, safe to commit.
2. Set the remaining Worker secrets:

   ```bash
   npx wrangler secret put META_REDIRECT_URI
   # value: https://<your-worker-host>/api/meta/oauth/callback

   npx wrangler secret put ALLOWED_ORIGIN
   # value: https://YOUR-USERNAME.github.io   (origin only, no path)
   ```

   `ALLOWED_ORIGIN` is the one origin allowed to call the API from a
   browser. If it does not exactly match your GitHub Pages origin, the
   dashboard will load but every API call will fail with a CORS error.

## 5. Point the Meta app at the Worker

In the Meta app (see [META_SETUP.md](META_SETUP.md)):

- Add `https://<your-worker-host>/api/meta/oauth/callback` as a Valid
  OAuth Redirect URI — identical, character for character, to
  `META_REDIRECT_URI`.
- Confirm the Instagram professional account is linked to the Facebook
  Page.

## 6. Enable GitHub Pages and deploy the frontend

1. Push to `main` (including the `frontend/assets/js/config.js` change from
   step 4).
2. In the GitHub repository: **Settings → Pages → Build and deployment →
   Source: GitHub Actions**. (One-time setting.)
3. The **"Deploy frontend to GitHub Pages"** workflow
   (`.github/workflows/pages.yml`) runs on every push to `main` and
   publishes `frontend/`. Watch it under the **Actions** tab.
4. The dashboard will be live at
   `https://YOUR-USERNAME.github.io/aivora-autopilot/`.

Remember: free GitHub Pages requires a public repo. That is fine here
only because the frontend holds no secrets — keep it that way.

## 7. First-run setup (setup token flow)

1. Open `https://YOUR-USERNAME.github.io/aivora-autopilot/`.
2. On first run the dashboard asks for the **setup token**. Enter the
   `SETUP_TOKEN` value you generated in step 2. This claims the
   single-owner account — nobody else should ever have this token.
3. Complete the owner account setup the dashboard presents (credentials
   you choose; store them in your password manager).
4. Connect Facebook/Instagram: the dashboard sends you through Meta
   OAuth (redirecting via the Worker's
   `/api/meta/oauth/callback`), you approve the requested permissions,
   and you pick the Facebook Page and its linked Instagram professional
   account.
5. Confirm the dashboard shows your real Page/account names and real
   (possibly zero) stats — never placeholder numbers. If stats cannot
   be loaded, it should say so.
6. Set your preferences: timezone **Africa/Lagos** (default), posting
   windows, and which categories are AUTO vs APPROVAL. Promotions,
   pricing, discounts, sensitive topics, and uncertain claims always
   require approval — that rule cannot be switched off.
7. Do a safe first test: create one routine educational draft, review
   it, schedule it a few minutes ahead, and watch it publish. Then
   create one promotional draft and confirm it waits in the approval
   queue instead of publishing itself.

## Updating later

- **Frontend:** push to `main` → Pages redeploys automatically.
- **Worker:** apply any new D1 migrations (`--remote`) first, then
  `npx wrangler deploy` or run the manual Worker workflow.
- **Secrets:** `wrangler secret put <NAME>` overwrites; no redeploy
  needed for secret-only changes. Rotating `TOKEN_ENCRYPTION_KEY`
  invalidates stored Meta tokens (reconnect required); rotating
  `SETUP_TOKEN` only matters before first-run setup is complete.
- **Before every deploy:** `node --test "tests/*.test.mjs"` should pass.

## Media storage (Supabase)

Before using uploads or AI image generation, complete
[SUPABASE_SETUP.md](SUPABASE_SETUP.md): private bucket `aivora-media`,
`SUPABASE_URL` in `worker/wrangler.toml`, and the
`SUPABASE_SERVICE_ROLE_KEY` Worker secret. Apply migration
`0002_media.sql` (`npx wrangler d1 migrations apply aivora-autopilot --remote`)
before deploying a Worker that expects it. Autopilot generates images
only; videos are always supplied by the owner.
