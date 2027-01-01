import test from 'node:test';
import assert from 'node:assert/strict';
import { META_SCOPES, buildOAuthUrl } from '../src/meta/meta.js';

test('Facebook-only scopes: exact set, no Instagram scopes', () => {
  assert.deepEqual([...META_SCOPES].sort(), [
    'pages_manage_posts', 'pages_read_engagement', 'pages_show_list', 'read_insights',
  ]);
  assert.ok(!META_SCOPES.some((s) => s.startsWith('instagram')));
});

test('OAuth URL requests only the Facebook scopes', () => {
  const url = new URL(buildOAuthUrl({
    META_APP_ID: '123', META_APP_SECRET: 'x',
    META_REDIRECT_URI: 'https://example.workers.dev/api/meta/oauth/callback',
    META_GRAPH_VERSION: 'v21.0',
  }, 'state123'));
  const scopes = url.searchParams.get('scope').split(',');
  assert.deepEqual(scopes.sort(), [...META_SCOPES].sort());
  assert.ok(!url.searchParams.get('scope').includes('instagram'));
});
