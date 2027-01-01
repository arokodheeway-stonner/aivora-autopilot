# Meta setup (Facebook Page + Instagram)

AIVORA AUTOPILOT publishes through the **official Meta Graph API** only.
No browser automation, no unofficial endpoints, no password sharing.

## Before you start

- You need a **Facebook Page** you administer.
- You need an **Instagram professional account** (Business or Creator —
  a personal account will not work) **linked to that Facebook Page**
  (Page Settings → Linked accounts → Instagram, or Instagram Settings →
  Accounts Centre). If the Instagram account is not linked to the Page,
  the API will not return it and Instagram publishing will not work.
- You need a Meta developer account (developers.facebook.com) using the
  same Facebook profile that administers the Page.

## Create the Meta app

1. Go to developers.facebook.com → **My Apps → Create App**.
2. Choose an app type that supports Facebook Login and the Graph API
   (e.g. "Other" → "Business", following Meta's current prompts — the
   exact labels change; pick the option aimed at managing your own
   business assets).
3. Name it something recognisable, e.g. `AIVORA AUTOPILOT`, and link it
   to your business portfolio if prompted.
4. In the app dashboard, add the products you need:
   - **Facebook Login** (for the OAuth flow).
   - **Instagram** / Instagram Graph API access for the professional
     account, following the dashboard's current product names.
5. Note the **App ID** and **App Secret** from
   **Settings → Basic**. These become the Worker secrets `META_APP_ID`
   and `META_APP_SECRET`. The App Secret is a password: it goes only
   into `wrangler secret put`, never into the repo or frontend.

## OAuth redirect URI

In **Facebook Login → Settings**, add this exact **Valid OAuth Redirect
URI** (replace the host with your deployed Worker host):

```
https://<your-worker-host>/api/meta/oauth/callback
```

Rules that matter:

- It must match **character for character** — scheme, host, path, no
  trailing slash added or removed. A mismatch produces Meta's
  "URL blocked / redirect_uri not whitelisted" error.
- The same value must be set as the Worker secret `META_REDIRECT_URI`.
- If the Worker URL changes (new subdomain/custom domain), update both
  places.
- Also add your GitHub Pages origin
  (`https://YOUR-USERNAME.github.io`) to the app's allowed domains /
  site URL fields if the dashboard asks for them.

## Permissions requested

The OAuth flow requests exactly these permissions — no more:

| Permission | Why |
| --- | --- |
| `pages_show_list` | List the Pages you manage so you can pick the right one. |
| `pages_read_engagement` | Read the Page's posts/engagement for real stats in the dashboard. |
| `pages_manage_posts` | Create/publish posts on the Facebook Page. |
| `instagram_basic` | Read the linked Instagram professional account's basic profile/media. |
| `instagram_content_publish` | Publish media to the Instagram professional account. |
| `instagram_manage_comments` | Read/manage comments on Instagram media. |
| `read_insights` | Read Page/post insights for real performance numbers. |

If a permission is declined during OAuth, the matching feature simply
will not work — the dashboard must show that honestly rather than fake
data or silently retry with broader access.

## App Review and business verification — the honest part

- **Development mode:** while the app is in development mode, it only
  works for people who have a **role on the app** (admin/developer/
  tester) and for test assets. For a single-owner tool where the owner
  is the app admin publishing to their own Page, development mode can be
  enough to run — but Meta can still restrict some permissions/features
  until review, and policies change.
- **App Review:** several permissions above (notably the publishing and
  insights ones) normally require **Meta App Review** before they work
  for people/assets outside the app's roles. Review means submitting
  screencasts and written justifications for each permission and waiting
  for Meta's decision. Budget days to weeks, and expect possible
  rejection-and-resubmit rounds.
- **Business verification:** Meta may also require **business
  verification** of the business portfolio that owns the app/Page before
  granting advanced access. Have business documents/details ready if
  asked.
- There is **no legitimate shortcut** around review/verification. Do
  not use someone else's app, unofficial APIs, or automation that logs
  in as you — that risks the Page and Instagram account being restricted
  or banned.

Plan for this: build and test in development mode with your own
accounts first, then submit for review if/when you need access beyond
that.

## Tokens

- OAuth returns a user token; the Worker exchanges it for a long-lived
  token and derives the Page access token for publishing.
- Tokens are stored in D1 **encrypted** with `TOKEN_ENCRYPTION_KEY` and
  are never sent to the frontend.
- Tokens expire or can be revoked (password change, permission removal,
  Meta security checks). When that happens, publishing stops and the
  dashboard should prompt you to reconnect — it must not pretend posts
  went out. Reconnecting is just running the OAuth flow again from the
  dashboard.

## Scheduling note

All scheduling in the dashboard is presented in **Africa/Lagos** time by
default, regardless of where the Worker runs. Check the displayed time
before approving a scheduled post.
