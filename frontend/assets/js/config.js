/* AIVORA AUTOPILOT — frontend configuration.
 *
 * WORKER_API_URL is the deployed Cloudflare Worker (public URL, not a
 * secret). The owner can override it at runtime in Settings / login
 * Advanced; that value is stored in localStorage under "aivora_api_url"
 * and takes precedence. No secrets belong in this file — it is served
 * publicly from GitHub Pages.
 */
window.AIVORA_CONFIG = {
  WORKER_API_URL: "https://aivora-autopilot.arokodheeway.workers.dev"
};
