// Analytics from stored snapshots plus a live Meta attempt when connected.
// Missing data is reported as null + listed in `unavailable`. Nothing is
// estimated or fabricated.

import { logEvent, newId, nowIso } from '../db.js';
import { decryptSecret } from '../crypto.js';
import { fetchInsights } from '../meta/meta.js';

const METRICS = ['followers', 'reach', 'impressions', 'engagement', 'likes', 'comments', 'shares', 'views'];

/** Pure summary over snapshot rows. Totals are null when no row has that metric. */
export function summarizeSnapshots(rows, days) {
  const byPlatform = {};
  for (const platform of ['facebook']) {
    const platformRows = rows.filter((r) => r.platform === platform);
    const totals = {};
    for (const metric of METRICS) {
      const values = platformRows.map((r) => r[metric]).filter((v) => typeof v === 'number');
      if (!values.length) {
        totals[metric] = null;
      } else if (metric === 'followers') {
        // Followers is a point-in-time count: report the latest, not a sum.
        const latest = [...platformRows]
          .filter((r) => typeof r.followers === 'number')
          .sort((a, b) => String(b.metric_date).localeCompare(String(a.metric_date)))[0];
        totals[metric] = latest ? latest.followers : null;
      } else {
        totals[metric] = values.reduce((sum, v) => sum + v, 0);
      }
    }
    byPlatform[platform] = {
      totals,
      series: platformRows
        .map((r) => ({
          date: r.metric_date,
          followers: r.followers, reach: r.reach, impressions: r.impressions,
          engagement: r.engagement, likes: r.likes, comments: r.comments,
          shares: r.shares, views: r.views,
        }))
        .sort((a, b) => String(a.date).localeCompare(String(b.date))),
    };
  }
  const unavailable = [];
  for (const [platform, data] of Object.entries(byPlatform)) {
    for (const metric of METRICS) {
      if (data.totals[metric] === null) unavailable.push(`${platform}.${metric}`);
    }
  }
  return { days, platforms: byPlatform, unavailable };
}

async function connectedAccounts(db) {
  const { results } = await db
    .prepare("SELECT * FROM social_accounts WHERE is_connected = 1 AND platform = 'facebook'")
    .all();
  return results || [];
}

function lagosDate() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date());
}

/** Pull live insights for connected accounts and upsert today's snapshot. */
export async function syncAnalytics(env) {
  const db = env.DB;
  const accounts = await connectedAccounts(db);
  const synced = [];
  const unavailable = [];
  if (!accounts.length) {
    return { synced, unavailable: ['no_connected_accounts'], message: 'No connected Meta accounts to sync' };
  }
  for (const account of accounts) {
    if (!account.encrypted_token) {
      unavailable.push(`${account.platform}: no stored token`);
      continue;
    }
    try {
      const token = await decryptSecret(env, account.encrypted_token);
      const { metrics, unavailable: missing } = await fetchInsights(env, account, token);
      unavailable.push(...missing);
      const hasAny = METRICS.some((m) => typeof metrics[m] === 'number');
      if (!hasAny) continue;
      await db
        .prepare(
          `INSERT INTO analytics_snapshots
             (id, platform, account_id, metric_date, followers, reach, impressions, engagement, likes, comments, shares, views, raw_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(platform, account_id, metric_date) DO UPDATE SET
             followers = excluded.followers, reach = excluded.reach, impressions = excluded.impressions,
             engagement = excluded.engagement, likes = excluded.likes, comments = excluded.comments,
             shares = excluded.shares, views = excluded.views, raw_json = excluded.raw_json`,
        )
        .bind(
          newId('ana'), account.platform, account.account_id, lagosDate(),
          metrics.followers, metrics.reach, metrics.impressions, metrics.engagement,
          metrics.likes, metrics.comments, metrics.shares, metrics.views,
          JSON.stringify({ syncedAt: nowIso() }),
        )
        .run();
      synced.push({ platform: account.platform, accountId: account.account_id, metrics });
    } catch (err) {
      unavailable.push(`${account.platform}: ${err.message}`);
    }
  }
  await logEvent(db, {
    event: 'analytics.sync',
    message: `Synced ${synced.length} account(s)`,
    metadata: { unavailable },
  });
  return { synced, unavailable };
}

/** Summary for the API: snapshots for the window + optional live attempt. */
export async function getAnalyticsSummary(env, days = 7, { live = true } = {}) {
  const db = env.DB;
  const since = new Date(Date.now() - (days - 1) * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const { results } = await db
    .prepare('SELECT * FROM analytics_snapshots WHERE metric_date >= ? ORDER BY metric_date ASC')
    .bind(since)
    .all();
  const summary = summarizeSnapshots(results || [], days);

  let liveData = null;
  const accounts = await connectedAccounts(db);
  if (live && accounts.length) {
    liveData = {};
    for (const account of accounts) {
      if (!account.encrypted_token) {
        summary.unavailable.push(`${account.platform}.live: no stored token`);
        continue;
      }
      try {
        const token = await decryptSecret(env, account.encrypted_token);
        const { metrics, unavailable } = await fetchInsights(env, account, token);
        liveData[account.platform] = metrics;
        summary.unavailable.push(...unavailable.map((u) => `${u} (live)`));
      } catch (err) {
        summary.unavailable.push(`${account.platform}.live: ${err.message}`);
      }
    }
  } else if (!accounts.length) {
    summary.unavailable.push('live: no connected Meta accounts');
  }

  // Content-side counts are real database facts, always available.
  const counts = await db
    .prepare(
      `SELECT
         SUM(CASE WHEN status = 'PUBLISHED' THEN 1 ELSE 0 END) AS published,
         SUM(CASE WHEN status = 'SCHEDULED' THEN 1 ELSE 0 END) AS scheduled,
         SUM(CASE WHEN status = 'PENDING_APPROVAL' THEN 1 ELSE 0 END) AS pending_approval,
         SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) AS failed
       FROM content_items`,
    )
    .first();

  return {
    ...summary,
    live: liveData,
    content: {
      published: counts?.published ?? 0,
      scheduled: counts?.scheduled ?? 0,
      pendingApproval: counts?.pending_approval ?? 0,
      failed: counts?.failed ?? 0,
    },
    generatedAt: nowIso(),
  };
}
