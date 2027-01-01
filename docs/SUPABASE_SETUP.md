# Supabase Storage setup (media only)

AIVORA AUTOPILOT stores media in **Supabase Storage**. The backend itself
stays on **Cloudflare Workers + D1** — Supabase is used only as the file
store for:

- AI-generated images (`images/generated/`)
- Images you upload (`images/uploaded/`)
- **Videos you upload** (`videos/uploaded/`) — Autopilot generates
  **images only, never videos**
- Campaign media (`campaigns/<campaign-id>/`) and thumbnails (`thumbnails/`)

Until this is configured, uploads and image generation return an honest
`media_storage_not_configured` error. Nothing is faked.

## 1. Create the Supabase project (free tier is fine)

1. Go to <https://supabase.com> and sign up / sign in.
2. **New project** → name it e.g. `aivora-autopilot`, choose a strong
   database password (you will not need it for Autopilot, but keep it safe),
   pick the region closest to you, and create it. Wait for provisioning.

You do **not** need Supabase Auth, tables, or the Supabase database for
Autopilot — only Storage.

## 2. Create the bucket

1. In the project, open **Storage** in the left sidebar.
2. **New bucket** → name it exactly: `aivora-media`
3. Keep **Public bucket OFF** (private). The Worker creates time-limited
   signed URLs for dashboard previews (1 hour) and for Meta publishing
   (7 days), so private drafts are never publicly exposed.
   - Only turn Public ON if you fully understand that anyone with a file
     URL can view it forever; then also set `SUPABASE_BUCKET_PUBLIC = "true"`
     in `worker/wrangler.toml`.
4. Optional but recommended: set a file-size limit that fits your plan
   (e.g. 100 MB) and allowed MIME types `image/*, video/*`.

No storage policies are needed: the Worker uses the service-role key,
which bypasses row-level security, and the browser never talks to
Supabase directly.

## 3. Get the two configuration values

In the Supabase project: **Settings → API** (or **Project Settings → API**):

| Value | Where it goes | Secret? |
|---|---|---|
| **Project URL** (`https://<project-ref>.supabase.co`) | `SUPABASE_URL` in `worker/wrangler.toml` `[vars]` | No |
| **service_role key** | Cloudflare Worker secret `SUPABASE_SERVICE_ROLE_KEY` | **YES — never commit it, never put it in frontend code** |
| Bucket name | `SUPABASE_BUCKET` in `worker/wrangler.toml` (already `aivora-media`) | No |

⚠️ The **service_role** key has full access to your Supabase project.
Anyone who has it owns your storage. It belongs **only** in Cloudflare
Worker secrets. Do not paste it into GitHub, the dashboard, or chat.
The `anon` key is **not** used by Autopilot.

## 4. Configure the Worker

Edit `worker/wrangler.toml` and fill in your Project URL:

```toml
SUPABASE_URL = "https://<project-ref>.supabase.co"
SUPABASE_BUCKET = "aivora-media"
SUPABASE_BUCKET_PUBLIC = "false"
```

Then set the secret (from the `worker/` folder; you will be prompted to
paste the key — it is not stored in the repository):

```bash
cd worker
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
```

Apply the new database migration, then redeploy:

```bash
npx wrangler d1 migrations apply aivora-autopilot --remote
npx wrangler deploy
```

Migration `0002_media.sql` is additive: it widens media records for
Supabase storage references and adds the VIDEO REQUIRED fields. Existing
posts and media rows are preserved.

## 5. AI image generation

Image generation uses your existing AI provider (Settings → AI provider):

- an API key (Settings or the `AI_API_KEY` secret), **and**
- an **image model** — set it in Settings → AI provider → *Image model*,
  or as the `AI_IMAGE_MODEL` Worker variable.

Your provider must support the OpenAI-compatible
`POST /images/generations` endpoint. If either piece is missing, the
dashboard says exactly which one — no placeholder images are invented.
Generated images are wrapped in the AIVORA brand palette automatically
and stored under `images/generated/`.

## 6. How publishing gets media

- **Dashboard preview:** authenticated Worker endpoint returns a signed
  URL valid for 1 hour.
- **Meta (Facebook/Instagram):** at publish time the Worker mints a fresh
  signed URL valid for **7 days** and hands that to Meta, which fetches
  the file itself. That is long enough for Meta's processing, including
  Instagram video containers.
- The database stores the Supabase **storage path** as the source of
  truth, so expiring URLs are always re-minted, never stale.

## 7. Limits to know (check current values)

- **Supabase free tier** (at time of writing, verify): about 1 GB file
  storage and limited egress per month; projects may pause after
  inactivity on free plans. Videos are large — a few phone videos can
  fill 1 GB. Delete/replace from the Media Library to reclaim space.
- **Upload size through the Worker:** images up to 20 MB, videos up to
  100 MB (Cloudflare request-body ceiling). Compress longer videos
  before uploading. A future option for very large videos is a
  direct-to-Supabase signed upload URL; it is not required to start.
- **Meta** has its own media size/format rules for publishing; a video
  Meta rejects will surface as a failed publication with Meta's reason.

## 8. Troubleshooting

- `media_storage_not_configured` → `SUPABASE_URL` is blank in
  `wrangler.toml` (redeploy after editing) or the
  `SUPABASE_SERVICE_ROLE_KEY` secret is missing.
- `media_storage_error … Bucket not found` → the bucket name does not
  match `SUPABASE_BUCKET` (must be `aivora-media` unless you changed both).
- `media_storage_error … Invalid API key / JWT` → the wrong key was
  saved (use **service_role**, not `anon`), or it was rotated in Supabase.
- Image generation 503 → read the message: it names whether the AI key,
  the image model, or Supabase storage is missing.
