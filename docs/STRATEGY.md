# Autonomous AI Content Strategist

AIVORA AUTOPILOT can plan, schedule and publish three connected Facebook
Page posts a day on its own. This is Facebook-only; Instagram is not used.

## How it works

1. **Knowledge profile** (dashboard → More → **AI Strategy**): describe the
   business, goals, projects, products/services, target audience, links and
   paste any documents/notes into *Materials*. This is the foundation for
   every planned post. The AI will not invent a business for you — planning
   refuses until a description exists.
2. **Analysis before planning**: the planner reads your recent published
   posts, already-scheduled/pending posts and stored Facebook analytics
   snapshots, identifies covered topics and gaps, and chooses the logical
   next topics. Repetitive plans are flagged **needs attention** instead of
   being scheduled.
3. **Daily sequencing** (Africa/Lagos, editable in Settings):
   - **08:00 Morning** — introduce a topic
   - **13:00 Afternoon** — show how to apply it
   - **19:00 Night** — example, lesson or discussion question

   Times are stored in UTC in the database and displayed in Africa/Lagos.
4. **Hybrid approval is never bypassed**: routine educational posts are
   scheduled automatically; promotions, pricing, announcements and sensitive
   content go to **Approvals** and never publish without you.
5. **Media**: images are auto-generated (branded palette) only when an image
   model is configured; otherwise posts are text-only — never a fake image.
   Videos are **never generated**: a video slot is marked VIDEO REQUIRED and
   you are notified to upload your own video.
6. **Automation**: with *Autonomous planning* on (Settings), the existing
   5-minute Cloudflare cron keeps today + tomorrow planned and publishes due
   approved posts. It does not need your browser or phone. The **emergency
   pause** in Settings stops both planning and publishing immediately;
   scheduled posts are kept, not deleted.
7. **Duplicate prevention**: each date+slot can exist only once in the
   database, so restarts and overlapping cron runs cannot double-post.

## Required configuration

- **Groq (all text generation)**: add the `GROQ_API_KEY` Worker secret in
  Cloudflare: Workers & Pages → `aivora-autopilot` → Settings → Variables
  and Secrets → Add → type **Secret**, name `GROQ_API_KEY`, paste key,
  Deploy. Model comes from the `GROQ_MODEL` Worker variable
  (default `openai/gpt-oss-120b`, set in `worker/wrangler.toml`).
  The key is never entered in the dashboard, frontend or GitHub.
  Without it, planning returns an honest `ai_not_configured` error.
- **Image model** (optional, separate provider — Groq has no image
  generation): Settings → image provider base URL/key/model, plus
  Supabase Storage configured, for auto-generated branded images.
- **Knowledge profile** filled in (AI Strategy page).
- **Autonomous planning** switched on (Settings) for hands-free top-ups, or
  use **Generate plan** on the AI Strategy page manually.
- Facebook Page connected (Accounts) for publishing.

## API

- `GET/PUT /api/strategy/knowledge` — knowledge profile
- `GET /api/strategy/plan` — settings, knowledge, upcoming slots with
  rationale, recent published, opportunities
- `POST /api/strategy/plan/generate` `{days}` — plan missing slots
- Settings: `autonomousEnabled`, `postingTimes {morning, afternoon, night}`
  via `PUT /api/settings`

Database: migration `0003_strategy.sql` adds `ai_knowledge` and
`content_plan_slots` (additive only).
