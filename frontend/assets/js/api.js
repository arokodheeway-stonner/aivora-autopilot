/* AIVORA AUTOPILOT — API client for the Cloudflare Worker.
 * Base URL: localStorage "aivora_api_url" override first, then
 * window.AIVORA_CONFIG.WORKER_API_URL (see config.js).
 * Auth: Bearer session token from localStorage "aivora_session";
 * CSRF token from localStorage "aivora_csrf" sent as X-CSRF-Token
 * on every mutation. Errors are thrown as {status, error, message}.
 */
(function () {
  "use strict";

  function getBase() {
    var override = "";
    try { override = localStorage.getItem("aivora_api_url") || ""; } catch (e) { /* storage unavailable */ }
    var base = override.trim() ||
      (window.AIVORA_CONFIG && window.AIVORA_CONFIG.WORKER_API_URL) || "";
    return base.replace(/\/+$/, "");
  }

  function setBase(url) {
    try {
      if (url && url.trim()) localStorage.setItem("aivora_api_url", url.trim().replace(/\/+$/, ""));
      else localStorage.removeItem("aivora_api_url");
    } catch (e) { /* storage unavailable */ }
  }

  function isPlaceholder() {
    return getBase().indexOf("YOUR-SUBDOMAIN") !== -1 || !getBase();
  }

  function session() {
    try { return localStorage.getItem("aivora_session") || ""; } catch (e) { return ""; }
  }
  function csrf() {
    try { return localStorage.getItem("aivora_csrf") || ""; } catch (e) { return ""; }
  }
  function setSession(token, csrfToken, username) {
    try {
      if (token) localStorage.setItem("aivora_session", token);
      if (csrfToken) localStorage.setItem("aivora_csrf", csrfToken);
      if (username) localStorage.setItem("aivora_username", username);
    } catch (e) { /* storage unavailable */ }
  }
  function clearSession() {
    try {
      localStorage.removeItem("aivora_session");
      localStorage.removeItem("aivora_csrf");
      localStorage.removeItem("aivora_username");
    } catch (e) { /* storage unavailable */ }
  }
  function username() {
    try { return localStorage.getItem("aivora_username") || ""; } catch (e) { return ""; }
  }

  async function request(method, path, body) {
    var base = getBase();
    if (!base) {
      throw { status: 0, error: "api_not_configured",
        message: "No API URL is configured. Set your Worker URL in Settings." };
    }
    var headers = { "Accept": "application/json" };
    var token = session();
    if (token) headers["Authorization"] = "Bearer " + token;
    var isMutation = method !== "GET" && method !== "HEAD";
    if (isMutation && csrf()) headers["X-CSRF-Token"] = csrf();

    var options = { method: method, headers: headers };
    if (body !== undefined && body !== null) {
      if (typeof FormData !== "undefined" && body instanceof FormData) {
        options.body = body; // browser sets multipart boundary; do not set Content-Type
      } else {
        headers["Content-Type"] = "application/json";
        options.body = JSON.stringify(body);
      }
    }

    var res;
    try {
      res = await fetch(base + path, options);
    } catch (networkError) {
      throw { status: 0, error: "network_error",
        message: "Could not reach the API at " + base + ". Check the Worker URL and your connection." };
    }

    var data = null;
    var text = await res.text();
    if (text) {
      try { data = JSON.parse(text); } catch (e) { data = { message: text }; }
    }
    if (!res.ok) {
      var err = {
        status: res.status,
        error: (data && data.error) || ("http_" + res.status),
        message: (data && data.message) || ("Request failed (" + res.status + ")."),
        data: data
      };
      if (res.status === 401 && path.indexOf("/api/auth/") !== 0) {
        clearSession();
        window.dispatchEvent(new CustomEvent("aivora:unauthorized"));
      }
      throw err;
    }
    return data || {};
  }

  window.AivoraAPI = {
    getBase: getBase,
    setBase: setBase,
    isPlaceholder: isPlaceholder,
    session: session,
    setSession: setSession,
    clearSession: clearSession,
    username: username,
    request: request,
    get: function (path) { return request("GET", path); },
    post: function (path, body) { return request("POST", path, body === undefined ? {} : body); },
    put: function (path, body) { return request("PUT", path, body === undefined ? {} : body); },
    del: function (path) { return request("DELETE", path); },
    upload: function (path, formData) { return request("POST", path, formData); }
  };
})();
