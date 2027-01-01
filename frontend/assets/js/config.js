/* AIVORA AUTOPILOT — frontend configuration.
 *
 * PLACEHOLDER: replace YOUR-SUBDOMAIN with your real Cloudflare Workers
 * subdomain after deploying the Worker, e.g.
 *   https://aivora-autopilot.aivora.workers.dev
 * Alternatively, the owner can set the API URL at runtime in Settings
 * (or on the login screen); that value is stored in localStorage under
 * "aivora_api_url" and takes precedence over this file. No secrets belong
 * in this file — it is served publicly from GitHub Pages.
 */
window.AIVORA_CONFIG = {
  WORKER_API_URL: "https://aivora-autopilot.YOUR-SUBDOMAIN.workers.dev"
};
