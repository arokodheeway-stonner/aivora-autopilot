/* AIVORA AUTOPILOT — single-owner SPA (hash routing, no build step).
 * All data comes from the Worker API; nothing here invents statistics,
 * posts, or AI output. Unavailable values are labelled as unavailable.
 */
(function () {
  "use strict";
  var API = window.AivoraAPI;
  var appEl = document.getElementById("app");
  var authEl = document.getElementById("authApp");
  var shellEl = document.getElementById("shell");
  var state = { timezone: "Africa/Lagos", settings: null, calMode: "month", calCursor: new Date(), analyticsDays: 7, pendingApprovals: null };
  /* Fallback mirrors the seeded content_categories rows; the Worker rejects
     unknown category ids, so option values must be ids, labels are names. */
  var CATEGORIES = [
    { id: "ai-education", name: "AI Education", mode: "AUTO" },
    { id: "ai-tutorial", name: "AI Tutorial", mode: "AUTO" },
    { id: "ai-tools", name: "AI Tools", mode: "AUTO" },
    { id: "creator-education", name: "Creator Education", mode: "AUTO" },
    { id: "motivation", name: "Motivation", mode: "AUTO" },
    { id: "marketing", name: "Marketing", mode: "APPROVAL" },
    { id: "promotion", name: "Promotion", mode: "APPROVAL" },
    { id: "announcement", name: "Announcement", mode: "APPROVAL" }
  ];
  var TONES = ["Warm and encouraging", "Professional", "Playful", "Inspirational", "Direct and clear"];
  var TIMEZONES = ["Africa/Lagos", "Africa/Accra", "Africa/Nairobi", "Africa/Johannesburg", "Europe/London", "Europe/Paris", "America/New_York", "America/Chicago", "America/Los_Angeles", "Asia/Dubai", "Asia/Kolkata", "UTC"];

  /* ---------- helpers ---------- */
  /* One inline SVG line-icon set (stroke currentColor, 1.8, rounded caps).
     Replaces all text-symbol icons. Names match the static nav in index.html. */
  var ICON_PATHS = {
    home: "<path d=\"M4 11.5 12 4l8 7.5\"/><path d=\"M6 10v9h12v-9\"/><path d=\"M10 19v-5h4v5\"/>",
    sparkles: "<path d=\"M12 4l1.7 4.3L18 10l-4.3 1.7L12 16l-1.7-4.3L6 10l4.3-1.7z\"/><path d=\"M19 15l.8 2 2 .8-2 .8L19 20.6l-.8-2-2-.8 2-.8z\"/>",
    calendar: "<rect x=\"4\" y=\"6\" width=\"16\" height=\"14\" rx=\"3\"/><path d=\"M4 10.5h16M8.5 4v4M15.5 4v4\"/>",
    check: "<circle cx=\"12\" cy=\"12\" r=\"8.5\"/><path d=\"m8.5 12.2 2.4 2.4 4.6-5\"/>",
    content: "<path d=\"M8 6h12M8 12h12M8 18h12\"/><circle cx=\"4.5\" cy=\"6\" r=\"1\" fill=\"currentColor\" stroke=\"none\"/><circle cx=\"4.5\" cy=\"12\" r=\"1\" fill=\"currentColor\" stroke=\"none\"/><circle cx=\"4.5\" cy=\"18\" r=\"1\" fill=\"currentColor\" stroke=\"none\"/>",
    media: "<rect x=\"4\" y=\"5\" width=\"16\" height=\"14\" rx=\"3\"/><circle cx=\"9\" cy=\"10\" r=\"1.6\"/><path d=\"m5 17 4.5-4 3 2.6L16 12l3 3\"/>",
    assistant: "<path d=\"M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1\"/><circle cx=\"12\" cy=\"12\" r=\"3.2\"/>",
    chart: "<path d=\"M4 4v15a1 1 0 0 0 1 1h15\"/><path d=\"M8 16v-5M12 16V8M16 16v-8\"/>",
    comments: "<path d=\"M20 12a7.5 7.5 0 0 1-7.5 7.5c-1.2 0-2.4-.3-3.4-.8L4 20l1.3-5A7.5 7.5 0 1 1 20 12z\"/><path d=\"M8.5 10.5h7M8.5 13.5h4.5\"/>",
    bell: "<path d=\"M6 16v-5a6 6 0 1 1 12 0v5l1.5 3h-15z\"/><path d=\"M10 21a2.2 2.2 0 0 0 4 0\"/>",
    accounts: "<circle cx=\"12\" cy=\"8.5\" r=\"3.5\"/><path d=\"M5 20a7 7 0 0 1 14 0\"/>",
    settings: "<path d=\"M5 7h9M18 7h1M5 12h3M12 12h7M5 17h11M20 17h-1\"/><circle cx=\"16\" cy=\"7\" r=\"2\"/><circle cx=\"10\" cy=\"12\" r=\"2\"/><circle cx=\"18\" cy=\"17\" r=\"2\"/>",
    more: "<circle cx=\"5\" cy=\"12\" r=\"1.4\" fill=\"currentColor\" stroke=\"none\"/><circle cx=\"12\" cy=\"12\" r=\"1.4\" fill=\"currentColor\" stroke=\"none\"/><circle cx=\"19\" cy=\"12\" r=\"1.4\" fill=\"currentColor\" stroke=\"none\"/>",
    alert: "<path d=\"M12 4 2.8 20h18.4z\"/><path d=\"M12 10v4.5\"/><circle cx=\"12\" cy=\"17.2\" r=\"1\" fill=\"currentColor\" stroke=\"none\"/>",
    refresh: "<path d=\"M20 12a8 8 0 1 1-2.3-5.6\"/><path d=\"M20 3.5V8h-4.5\"/>",
    prev: "<path d=\"m14.5 5.5-6.5 6.5 6.5 6.5\"/>",
    next: "<path d=\"m9.5 5.5 6.5 6.5-6.5 6.5\"/>",
    video: "<rect x=\"3\" y=\"6\" width=\"13\" height=\"12\" rx=\"3\"/><path d=\"m16 10.5 5-3v9l-5-3z\"/>",
    upload: "<path d=\"M12 16V5M7.5 9.5 12 5l4.5 4.5\"/><path d=\"M4 19h16\"/>",
    search: "<circle cx=\"11\" cy=\"11\" r=\"6.5\"/><path d=\"m16 16 4.5 4.5\"/>",
    trash: "<path d=\"M4 7h16M9 7V5h6v2M6.5 7l1 13h9l1-13M10 11v6M14 11v6\"/>",
    eye: "<path d=\"M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z\"/><circle cx=\"12\" cy=\"12\" r=\"3\"/>",
    external: "<path d=\"M14 5h5v5\"/><path d=\"M19 5l-7 7\"/><path d=\"M19 14v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5\"/>"
  };
  function icon(name) {
    return '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
      (ICON_PATHS[name] || ICON_PATHS.sparkles) + "</svg>";
  }

  function esc(v) {
    return String(v === null || v === undefined ? "" : v)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function safeUrl(v) {
    var s = String(v || "").trim();
    return /^https?:\/\//i.test(s) ? s : "";
  }
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function toast(msg, kind) {
    var root = document.getElementById("toastRoot");
    var el = document.createElement("div");
    el.className = "toast" + (kind ? " toast-" + kind : "");
    el.textContent = msg;
    root.appendChild(el);
    setTimeout(function () { el.remove(); }, 5200);
  }
  function errMsg(e) { return (e && e.message) || "Something went wrong. Please try again."; }
  function loading(label) {
    return '<div class="card state"><div class="spinner" aria-hidden="true"></div><p class="muted">' + esc(label || "Loading…") + "</p></div>";
  }
  function emptyState(iconName, title, body, actionHtml) {
    return '<div class="card state"><span class="state-ico" aria-hidden="true">' + icon(iconName) + "</span><h2>" + esc(title) +
      '</h2><p class="muted">' + esc(body) + "</p>" + (actionHtml || "") + "</div>";
  }
  function notConnectedState() {
    return '<div class="card state"><span class="state-ico" aria-hidden="true">' + icon("alert") + '</span>' +
      "<h2>Worker not connected yet</h2>" +
      '<p class="muted">The dashboard is ready, but it cannot reach your Cloudflare Worker yet — ' +
      "the API URL is still the placeholder. Deploy the Worker, then paste its real URL in " +
      "Settings (or on the login screen). Nothing can publish until this is connected.</p>" +
      '<p class="small">API URL in use: <code>' + esc(API.getBase() || "(none)") + "</code></p>" +
      '<p><a class="btn btn-primary btn-sm" href="#/settings">Set API URL in Settings</a></p></div>';
  }
  function errorState(e, retryRoute) {
    if (API.isPlaceholder()) return notConnectedState();
    var extra = "";
    if (e && e.error === "ai_not_configured") {
      extra = '<p><a class="btn btn-primary btn-sm" href="#/settings">Configure AI provider in Settings</a></p>';
    } else if (e && e.status === 0) {
      extra = '<p class="small">API URL in use: <code>' + esc(API.getBase() || "(none)") + '</code></p>' +
        '<p><a class="btn btn-primary btn-sm" href="#/settings">Check API URL in Settings</a></p>';
    }
    return '<div class="card state"><span class="state-ico" aria-hidden="true">' + icon("alert") + '</span><h2>Could not load this</h2>' +
      '<p class="muted">' + esc(errMsg(e)) + "</p>" + extra +
      (retryRoute ? '<p><button type="button" class="btn btn-ghost btn-sm" data-retry="' + esc(retryRoute) + '">Try again</button></p>' : "") + "</div>";
  }
  function bindRetry(root) {
    $all("[data-retry]", root).forEach(function (b) {
      b.addEventListener("click", function () { render(); });
    });
  }
  function fmtDate(v) {
    if (!v) return "—";
    var d = new Date(v);
    if (isNaN(d.getTime())) return esc(v);
    try {
      return new Intl.DateTimeFormat("en-GB", { timeZone: state.timezone || "Africa/Lagos",
        day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }).format(d);
    } catch (e) { return d.toLocaleString(); }
  }
  function fmtNum(v) {
    if (v === null || v === undefined || v === "") return null;
    var n = Number(v);
    return isNaN(n) ? null : n.toLocaleString("en-GB");
  }
  function localInputValue(v) {
    if (!v) return "";
    var d = new Date(v);
    if (isNaN(d.getTime())) return "";
    var pad = function (n) { return String(n).padStart(2, "0"); };
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) +
      "T" + pad(d.getHours()) + ":" + pad(d.getMinutes());
  }
  function asArray(v) {
    if (Array.isArray(v)) return v;
    if (v && Array.isArray(v.items)) return v.items;
    if (v && Array.isArray(v.data)) return v.data;
    if (v && Array.isArray(v.results)) return v.results;
    return [];
  }
  function statusBadge(status) {
    var s = String(status || "draft").toLowerCase().replace(/[\s-]+/g, "_");
    return '<span class="badge st-' + esc(s) + '">' + esc(s.replace(/_/g, " ")) + "</span>";
  }
  function platformLabel(platforms) {
    var list = Array.isArray(platforms) ? platforms : (platforms ? [platforms] : []);
    var names = list.map(function (p) { return String(p).toLowerCase(); })
      .filter(function (p) { return p === "facebook" || p === "fb"; })
      .map(function () { return "Facebook"; });
    return names.length ? "Facebook" : "Facebook";
  }
  function pageHead(eyebrow, title, sub, actionsHtml) {
    return '<div class="row-between mb"><div><p class="eyebrow">' + esc(eyebrow) + "</p><h1>" + esc(title) + "</h1>" +
      (sub ? '<p class="muted">' + esc(sub) + "</p>" : "") + "</div>" +
      (actionsHtml ? '<div class="row">' + actionsHtml + "</div>" : "") + "</div>";
  }
  function busy(btn, on, label) {
    if (!btn) return;
    if (on) { btn.dataset.label = btn.innerHTML; btn.disabled = true; btn.textContent = label || "Working…"; }
    else { btn.disabled = false; if (btn.dataset.label) btn.innerHTML = btn.dataset.label; }
  }
  function confirmAction(message) { return window.confirm(message); }
  function openModal(html) {
    var root = document.getElementById("modalRoot");
    root.innerHTML = '<div class="modal-backdrop" data-close><div class="modal" role="dialog" aria-modal="true">' + html + "</div></div>";
    $(".modal-backdrop", root).addEventListener("click", function (e) {
      if (e.target.hasAttribute("data-close")) closeModal();
    });
    $all("[data-close-btn]", root).forEach(function (b) { b.addEventListener("click", closeModal); });
  }
  function closeModal() { document.getElementById("modalRoot").innerHTML = ""; }
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeModal(); });

  /* Content card, shared by dashboard / content / approvals / calendar. */
  function formatLabel(item) {
    if (!item) return "";
    var fmt = item.contentFormat || item.format || "";
    var words = item.wordCount;
    if (!fmt && !words) return "";
    var label = fmt ? fmt.replace(/_/g, " ") : "post";
    var target = (item.targetWordMin && item.targetWordMax)
      ? " (target " + item.targetWordMin + "–" + item.targetWordMax + ")" : "";
    return label + (words ? " · " + words + " words" + target : "");
  }
  function contentCard(item, opts) {
    opts = opts || {};
    var img = safeUrl(item.imageUrl);
    var when = item.scheduledAt ? "Scheduled " + fmtDate(item.scheduledAt)
      : item.publishedAt ? "Published " + fmtDate(item.publishedAt)
      : "Created " + fmtDate(item.createdAt);
    var waitingVideo = item.waitingForVideo || item.mediaStatus === "waiting_for_video" ||
      (item.mediaRequirement === "video" && !item.videoUrl && !item.mediaId);
    var thumb = img ? '<img class="thumb" src="' + esc(img) + '" alt="" loading="lazy">'
      : '<span class="thumb thumb-placeholder" aria-hidden="true">' + icon(waitingVideo ? "video" : "sparkles") + "</span>";
    var mediaBadge = waitingVideo
      ? '<p class="small"><span class="pill pill-bad">' + icon("video") + ' VIDEO REQUIRED — waiting for your video</span></p>'
      : (item.mediaRequirement === "video" && (item.videoUrl || item.mediaId)
        ? '<p class="small"><span class="pill pill-teal">' + icon("video") + ' Video attached</span></p>' : "");
    var classification = item.classification
      ? '<p class="small"><span class="pill ' + (/approval|sensitive|promo|pric/i.test(item.classification) ? "pill-warn" : "pill-teal") + '">' +
        esc(item.classification) + "</span>" +
        (item.classificationReason ? ' <span class="muted">' + esc(item.classificationReason) + "</span>" : "") + "</p>" : "";
    var actions = opts.actions === false ? "" :
      '<div class="row mt">' +
      '<button type="button" class="btn btn-ghost btn-sm" data-act="preview" data-id="' + esc(item.id) + '">Preview</button>' +
      '<a class="btn btn-ghost btn-sm" href="#/create?id=' + encodeURIComponent(item.id) + '">Edit</a>' +
      (opts.approval ? '<button type="button" class="btn btn-primary btn-sm" data-act="approve" data-id="' + esc(item.id) + '">Approve</button>' +
        '<button type="button" class="btn btn-danger btn-sm" data-act="reject" data-id="' + esc(item.id) + '">Reject</button>' : "") +
      '<button type="button" class="btn btn-gold btn-sm" data-act="publish-now" data-id="' + esc(item.id) + '">Publish now</button>' +
      '<button type="button" class="btn btn-ghost btn-sm" data-act="schedule" data-id="' + esc(item.id) + '">Schedule</button>' +
      (waitingVideo ? '<label class="btn btn-coral btn-sm">' + icon("upload") + ' Upload video' +
        '<input type="file" accept="video/*" hidden data-video-upload="' + esc(item.id) + '"></label>' : "") +
      '<button type="button" class="btn btn-danger btn-sm" data-act="cancel" data-id="' + esc(item.id) + '">Cancel</button></div>';
    return '<article class="card list-item">' + thumb + '<div class="item-main">' +
      '<div class="row-between"><span class="item-title">' + esc(item.title || item.topic || "Untitled post") + "</span>" + statusBadge(item.status) + "</div>" +
      '<p class="small muted">' + esc(platformLabel(item.platforms)) + (item.category ? " · " + esc(item.category) : "") + " · " + esc(when) +
      (formatLabel(item) ? " · " + esc(formatLabel(item)) : "") + "</p>" +
      (item.caption ? '<p class="caption-preview clamp">' + esc(item.caption) + "</p>" : "") +
      (item.hashtags ? '<p class="small" style="color:var(--teal-dark)">' + esc(Array.isArray(item.hashtags) ? item.hashtags.join(" ") : item.hashtags) + "</p>" : "") +
      classification + mediaBadge +
      (item.error ? '<div class="alert alert-error">' + esc(item.error) + "</div>" : "") +
      actions + "</div></article>";
  }

  function bindContentActions(root, itemsById, refresh) {
    $all("[data-act]", root).forEach(function (btn) {
      btn.addEventListener("click", async function () {
        var id = btn.getAttribute("data-id");
        var act = btn.getAttribute("data-act");
        var item = itemsById[id] || { id: id };
        try {
          if (act === "preview") { previewContent(item, refresh); return; }
          if (act === "schedule") { scheduleModal(item, refresh); return; }
          if (act === "publish-now" && !confirmAction("Publish this post now to " + platformLabel(item.platforms) + "?")) return;
          if (act === "reject" && !confirmAction("Reject this post? It will not be published.")) return;
          if (act === "cancel" && !confirmAction("Cancel this post?")) return;
          busy(btn, true);
          await API.post("/api/content/" + encodeURIComponent(id) + "/" + act, {});
          toast(act === "approve" ? "Approved." : act === "publish-now" ? "Publishing requested." :
            act === "reject" ? "Rejected." : "Cancelled.", "ok");
          closeModal();
          if (refresh) refresh(); else render();
        } catch (e) { toast(errMsg(e), "error"); busy(btn, false); }
      });
    });
    $all("[data-video-upload]", root).forEach(function (input) {
      input.addEventListener("change", async function () {
        var file = input.files && input.files[0];
        if (!file) return;
        var postId = input.getAttribute("data-video-upload");
        var form = new FormData(); form.append("file", file); form.append("postId", postId);
        toast("Uploading your video…");
        try {
          await API.upload("/api/media/upload", form);
          toast("Video uploaded and attached. Preview it before approval or scheduling.", "ok");
          if (refresh) refresh(); else render();
        } catch (e) { toast(errMsg(e), "error"); }
      });
    });
  }
  function previewContent(item, refresh) {
    var img = safeUrl(item.imageUrl), vid = safeUrl(item.videoUrl);
    openModal(
      '<div class="row-between"><h2>' + esc(item.title || item.topic || "Post preview") + "</h2>" + statusBadge(item.status) + "</div>" +
      '<p class="small muted">' + esc(platformLabel(item.platforms)) + (item.category ? " · " + esc(item.category) : "") +
      (formatLabel(item) ? " · " + esc(formatLabel(item)) : "") +
      (item.qualityScore != null ? " · quality " + esc(item.qualityScore) + "/100" : "") + "</p>" +
      (img ? '<img class="preview" src="' + esc(img) + '" alt="Post image">' : "") +
      (vid ? '<video class="preview" src="' + esc(vid) + '" controls preload="metadata" playsinline></video>' : "") +
      (item.waitingForVideo || item.mediaStatus === "waiting_for_video"
        ? '<div class="alert alert-warn"><strong>VIDEO REQUIRED.</strong> Upload your video for this post — it cannot be approved or published until you supply one. Autopilot never generates videos.</div>' : "") +
      '<p class="caption-preview mt">' + esc(item.caption || "(No caption yet)") + "</p>" +
      (item.hashtags ? '<p style="color:var(--teal-dark)">' + esc(Array.isArray(item.hashtags) ? item.hashtags.join(" ") : item.hashtags) + "</p>" : "") +
      (item.classification ? '<p class="small"><strong>Classification:</strong> ' + esc(item.classification) +
        (item.classificationReason ? " — " + esc(item.classificationReason) : "") + "</p>" : "") +
      '<p class="small muted">Created ' + esc(fmtDate(item.createdAt)) +
        (item.scheduledAt ? " · Scheduled " + esc(fmtDate(item.scheduledAt)) : "") +
        (item.publishedAt ? " · Published " + esc(fmtDate(item.publishedAt)) : "") + "</p>" +
      (item.error ? '<div class="alert alert-error">' + esc(item.error) + "</div>" : "") +
      '<div class="row mt"><a class="btn btn-ghost btn-sm" href="#/create?id=' + encodeURIComponent(item.id) + '" data-close-btn>Edit</a>' +
      '<button type="button" class="btn btn-primary btn-sm" data-act="approve" data-id="' + esc(item.id) + '">Approve</button>' +
      '<button type="button" class="btn btn-gold btn-sm" data-act="publish-now" data-id="' + esc(item.id) + '">Publish now</button>' +
      '<button type="button" class="btn btn-ghost btn-sm" data-act="schedule" data-id="' + esc(item.id) + '">Schedule</button>' +
      '<button type="button" class="btn btn-danger btn-sm" data-act="reject" data-id="' + esc(item.id) + '">Reject</button>' +
      '<button type="button" class="btn btn-ghost btn-sm" data-close-btn>Close</button></div>'
    );
    var byId = {}; byId[item.id] = item;
    bindContentActions(document.getElementById("modalRoot"), byId, refresh);
    $all("[data-close-btn]", document.getElementById("modalRoot")).forEach(function (b) {
      b.addEventListener("click", closeModal);
    });
  }
  function scheduleModal(item, refresh) {
    openModal('<h2>Schedule post</h2><p class="muted small">' + esc(item.title || item.topic || "") +
      "</p><label for=\"schedAt\">Date &amp; time (" + esc(state.timezone) + ')</label>' +
      '<input type="datetime-local" id="schedAt">' +
      '<div class="row mt"><button type="button" class="btn btn-primary" id="schedSave">Schedule</button>' +
      '<button type="button" class="btn btn-ghost" data-close-btn>Cancel</button></div>');
    $("[data-close-btn]").addEventListener("click", closeModal);
    $("#schedSave").addEventListener("click", async function () {
      var val = $("#schedAt").value;
      if (!val) { toast("Choose a date and time first.", "error"); return; }
      var btn = this; busy(btn, true, "Scheduling…");
      try {
        await API.post("/api/content/" + encodeURIComponent(item.id) + "/schedule",
          { scheduledAt: new Date(val).toISOString() });
        toast("Scheduled for " + fmtDate(new Date(val).toISOString()) + ".", "ok");
        closeModal(); if (refresh) refresh(); else render();
      } catch (e) { toast(errMsg(e), "error"); busy(btn, false); }
    });
  }

  /* ---------- auth views ---------- */
  /* Worker API URL state: valid = parseable https URL (http allowed only
   * for localhost development). Placeholder/missing/invalid must be
   * visible, never hidden inside a collapsed Advanced section. */
  function apiUrlState() {
    var value = API.getBase();
    if (!value) return { value: value, problem: "missing" };
    if (value.indexOf("YOUR-SUBDOMAIN") !== -1) return { value: value, problem: "placeholder" };
    try {
      var u = new URL(value);
      var local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
      if (u.protocol === "https:" || (local && u.protocol === "http:")) return { value: value, problem: "" };
      return { value: value, problem: "invalid" };
    } catch (e) { return { value: value, problem: "invalid" }; }
  }
  function apiUrlField(opts) {
    opts = opts || {};
    var st = apiUrlState();
    var warn = st.problem === "placeholder"
      ? '<div class="alert alert-warn"><strong>Worker not connected yet.</strong> The API URL is still the placeholder — paste your deployed Worker URL below.</div>'
      : st.problem === "missing"
        ? '<div class="alert alert-warn"><strong>No Worker API URL is set.</strong> Paste your deployed Worker URL below.</div>'
        : st.problem === "invalid"
          ? '<div class="alert alert-warn"><strong>The Worker API URL looks invalid.</strong> It should be a full https address, e.g. https://aivora-autopilot.your-subdomain.workers.dev</div>'
          : "";
    var field = '<label for="apiUrl">Worker API URL</label>' +
      '<input id="apiUrl" type="url" inputmode="url" autocomplete="url" autocapitalize="none" spellcheck="false" placeholder="https://aivora-autopilot.your-subdomain.workers.dev" value="' + esc(st.value) + '">' +
      '<p class="field-hint">Stored only in this browser (localStorage). Leave as-is if config.js already has your real Worker URL.</p>';
    if (!opts.advanced) return warn + field;
    return '<details class="advanced"' + (st.problem ? " open" : "") + '>' +
      '<summary><span>Advanced · Worker API URL</span>' +
      (st.problem ? '<span class="pill pill-warn">Needs setup</span>' : '<span class="pill pill-ok">Connected</span>') +
      '</summary><div class="advanced-body">' + warn + field +
      '<div class="row mt"><button type="button" class="btn btn-ghost btn-sm" id="testApiUrlBtn">Test connection</button></div>' +
      '<div id="apiTestAlert" aria-live="polite"></div></div></details>';
  }
  function bindApiUrlAdvanced() {
    var btn = $("#testApiUrlBtn");
    if (!btn) return;
    btn.addEventListener("click", async function () {
      saveApiUrlFromField();
      var box = $("#apiTestAlert");
      var st = apiUrlState();
      if (st.problem) {
        box.innerHTML = '<div class="alert alert-warn">Enter a valid https Worker URL first, then test again.</div>';
        return;
      }
      busy(btn, true, "Testing…");
      try {
        var health = await API.get("/api/health");
        box.innerHTML = '<div class="alert alert-ok">Worker reachable' +
          (health && health.status ? " — status: " + esc(health.status) : "") + ".</div>";
      } catch (e) {
        box.innerHTML = '<div class="alert alert-error">' + esc(errMsg(e)) + "</div>";
      } finally { busy(btn, false); }
    });
  }
  /* Pending-approvals badge: only from data already loaded (dashboard
   * counts / approvals list) — no extra API calls. */
  function updateApprovalsBadge() {
    var n = state.pendingApprovals;
    $all("[data-approvals-badge]").forEach(function (el) {
      if (typeof n === "number" && n > 0) {
        el.textContent = n > 99 ? "99+" : String(n);
        el.hidden = false;
        el.setAttribute("aria-label", n + " waiting for approval");
      } else { el.hidden = true; el.textContent = ""; }
    });
  }
  function saveApiUrlFromField() {
    var field = $("#apiUrl");
    if (field) API.setBase(field.value);
  }
  function showAuth(html) {
    shellEl.hidden = true; authEl.hidden = false; authEl.innerHTML = html;
    if (!authEl.dataset.focusScroll) {
      authEl.dataset.focusScroll = "1";
      authEl.addEventListener("focusin", function (e) {
        var t = e.target;
        if (t && /INPUT|TEXTAREA|SELECT/.test(t.tagName)) {
          setTimeout(function () { t.scrollIntoView({ block: "center", behavior: "smooth" }); }, 250);
        }
      });
    }
  }
  function authCard(inner) {
    return '<section class="card auth-card"><a class="brand" href="#/login"><span class="brand-mark"><img src="assets/images/aivora-icon.png" alt="AIVORA logo"></span>' +
      '<span class="brand-text"><strong>AIVORA</strong><small>AUTOPILOT</small></span></a>' + inner + "</section>";
  }
  function viewLogin(notice) {
    showAuth(authCard(
      '<p class="eyebrow">Welcome back</p><h1>Owner login</h1>' +
      '<p class="muted">Your private dashboard for Facebook Page automation.</p>' +
      (notice ? '<div class="alert alert-warn">' + esc(notice) + "</div>" : "") +
      '<form id="loginForm"><label for="username">Username</label><input id="username" autocomplete="username" required>' +
      '<label for="password">Password</label><input id="password" type="password" autocomplete="current-password" required>' +
      apiUrlField({ advanced: true }) +
      '<p class="mt"><button type="submit" class="btn btn-primary btn-block" id="loginBtn">Log in</button></p></form>' +
      '<p class="small muted">First time here? If setup has not been done yet, you will be taken to owner setup automatically.</p>'
    ));
    bindApiUrlAdvanced();
    $("#loginForm").addEventListener("submit", async function (e) {
      e.preventDefault(); saveApiUrlFromField();
      var btn = $("#loginBtn"); busy(btn, true, "Logging in…");
      try {
        var res = await API.post("/api/auth/login", { username: $("#username").value.trim(), password: $("#password").value });
        API.setSession(res.token, res.csrfToken, res.username || $("#username").value.trim());
        toast("Welcome back.", "ok");
        location.hash = "#/dashboard"; render();
      } catch (err) { toast(errMsg(err), "error"); busy(btn, false); }
    });
  }
  function viewSetup(notice) {
    showAuth(authCard(
      '<p class="eyebrow">First-time setup</p><h1>Create owner account</h1>' +
      '<p class="muted">This is a private, single-owner platform. Use the setup token you configured as a Worker secret, then choose your username and a strong password.</p>' +
      (notice ? '<div class="alert alert-warn">' + esc(notice) + "</div>" : "") +
      '<form id="setupForm"><label for="setupToken">Setup token</label><input id="setupToken" type="password" autocomplete="off" required>' +
      '<label for="username">Username</label><input id="username" autocomplete="username" required>' +
      '<label for="password">Password</label><input id="password" type="password" autocomplete="new-password" minlength="8" required>' +
      '<p class="field-hint">At least 8 characters. Never share it — it is sent only to your own Worker.</p>' +
      apiUrlField({ advanced: true }) +
      '<p class="mt"><button type="submit" class="btn btn-coral btn-block" id="setupBtn">Create owner account</button></p></form>'
    ));
    bindApiUrlAdvanced();
    $("#setupForm").addEventListener("submit", async function (e) {
      e.preventDefault(); saveApiUrlFromField();
      var btn = $("#setupBtn"); busy(btn, true, "Creating…");
      try {
        var username = $("#username").value.trim(), password = $("#password").value;
        var res = await API.post("/api/auth/setup", { setupToken: $("#setupToken").value, username: username, password: password });
        if (res && res.token) {
          API.setSession(res.token, res.csrfToken, res.username || username);
          toast("Owner account created. Welcome to AIVORA AUTOPILOT.", "ok");
          location.hash = "#/dashboard"; render();
        } else {
          var login = await API.post("/api/auth/login", { username: username, password: password });
          API.setSession(login.token, login.csrfToken, login.username || username);
          toast("Owner account created. Welcome to AIVORA AUTOPILOT.", "ok");
          location.hash = "#/dashboard"; render();
        }
      } catch (err) { toast(errMsg(err), "error"); busy(btn, false); }
    });
  }
  async function doLogout() {
    try { await API.post("/api/auth/logout", {}); } catch (e) { /* session may already be gone */ }
    API.clearSession();
    location.hash = "#/login";
    viewLogin("You have been logged out.");
  }

  /* ---------- dashboard ---------- */
  function accountPill(a) {
    var name = a.name || a.pageName || a.username || "";
    var platform = platformLabel([a.platform]);
    if (a.connected) {
      return '<div class="switch-row"><div><strong>' + esc(platform) + "</strong>" +
        (name ? ' <span class="muted">· ' + esc(name) + "</span>" : "") +
        (a.expiresAt ? '<p class="small muted">Access expires ' + esc(fmtDate(a.expiresAt)) + "</p>" : "") +
        '</div><span class="pill pill-ok">Connected</span></div>';
    }
    return '<div class="switch-row"><div><strong>' + esc(platform) + '</strong><p class="small muted">Not connected yet.</p></div>' +
      '<a class="btn btn-primary btn-sm" href="#/accounts">Connect</a></div>';
  }
  async function viewDashboard() {
    appEl.innerHTML = pageHead("Home", "Dashboard", "") +
      '<div class="skeleton-wrap" aria-hidden="true"><div class="skeleton skeleton-hero"></div>' +
      '<div class="grid grid-2"><div class="skeleton skeleton-card"></div><div class="skeleton skeleton-card"></div></div></div>' +
      '<p class="muted small" role="status">Loading your dashboard…</p>';
    try {
      var results = await Promise.all([
        API.get("/api/dashboard"),
        API.get("/api/content?status=PENDING_APPROVAL&limit=3").catch(function () { return null; }),
        API.get("/api/analytics/summary?days=7&live=0").catch(function () { return null; })
      ]);
      var d = results[0] || {};
      var pendingPreview = results[1] ? asArray(results[1].items || results[1].content || results[1]) : [];
      var analytics = results[2];
      var ap = d.autopilot || {};
      var counts = d.counts || {};
      function countOf(top, key) {
        if (typeof d[top] === "number") return d[top];
        if (typeof counts[key] === "number") return counts[key];
        return null;
      }
      var pending = countOf("pendingApprovals", "PENDING_APPROVAL");
      var scheduled = countOf("scheduled", "SCHEDULED");
      var published = countOf("published", "PUBLISHED");
      var failed = countOf("failed", "FAILED");
      var accounts = asArray(d.accounts);
      var fbList = accounts.filter(function (a) { return /facebook|fb/i.test(a.platform || ""); }); var fb = fbList.filter(function (a) { return a.connected; })[0] || fbList[0] || { platform: "facebook", connected: false };
      var paused = !!ap.paused, enabled = ap.enabled !== false;
      updateAutopilotPill(ap);
      if (typeof pending === "number") { state.pendingApprovals = pending; updateApprovalsBadge(); }
      var upcoming = asArray(d.upcoming);
      var recentPublished = asArray(d.recentPublished);
      function num(v) { var n = fmtNum(v); return n === null ? "—" : esc(n); }
      function sectionHead(iconName, title, href, linkLabel) {
        return '<div class="row-between"><h2 class="section-title">' + icon(iconName) + " " + esc(title) + "</h2>" +
          (href ? '<a class="small section-link" href="' + href + '">' + esc(linkLabel || "View all") + "</a>" : "") + "</div>";
      }
      /* Engagement: real snapshot totals only (live=0, no Meta call from dashboard). */
      var engHtml;
      var totals = analytics && analytics.platforms ? analytics.platforms : null;
      var fbT = totals && totals.facebook ? totals.facebook.totals || {} : {};
      if (fmtNum(fbT.engagement) !== null || fmtNum(fbT.reach) !== null) {
        engHtml = '<div class="mini-stats">' +
          '<div><p class="stat-label">Engagement · 7d</p><p class="stat-num-sm">' + num(fbT.engagement) + "</p></div>" +
          '<div><p class="stat-label">Reach · 7d</p><p class="stat-num-sm">' + num(fbT.reach) + "</p></div></div>" +
          '<p class="field-hint">From stored Meta snapshots. “—” means Meta did not provide it.</p>';
      } else {
        engHtml = '<p><span class="pill pill-warn">Unavailable</span></p>' +
          '<p class="small muted">No engagement data yet. Connect your Facebook Page and run an analytics sync — numbers are never estimated.</p>';
      }
      /* Recent activity derived only from real payload items. */
      var activity = recentPublished.map(function (i) {
          return { label: "Published", item: i, at: i.publishedAt || i.updatedAt || i.createdAt };
        }).concat(upcoming.map(function (i) {
          return { label: i.status === "APPROVED" ? "Approved, awaiting publish" : "Scheduled", item: i, at: i.scheduledAt || i.createdAt };
        })).sort(function (a, b) { return String(b.at || "").localeCompare(String(a.at || "")); }).slice(0, 5);
      appEl.innerHTML =
        '<div class="grid grid-2 mb dash-top">' +
        '<section class="hero"><p class="eyebrow">AIVORA AUTOPILOT</p>' +
        "<h1>Welcome" + (API.username() ? ", " + esc(API.username()) : "") + "</h1>" +
        "<p>" + (!enabled ? "Autopilot is switched off. Turn it on in Settings when you are ready."
          : paused ? "Autopilot is paused — nothing will publish automatically until you resume."
          : "Autopilot is on.") + "</p>" +
        '<p class="hero-rule">Routine educational posts may auto-publish; promotions, pricing and sensitive content always wait for your approval.</p>' +
        '<div class="row mt"><span class="pill ' + (!enabled ? "pill-bad" : paused ? "pill-warn" : "pill-ok") + '">' +
          (!enabled ? "Autopilot: Off" : paused ? "Autopilot: Paused" : "Autopilot: On") + "</span>" +
          (enabled
            ? '<button type="button" class="btn btn-gold btn-sm" id="pauseResumeBtn">' + (paused ? "Resume autopilot" : "Pause autopilot") + "</button>"
            : '<a class="btn btn-gold btn-sm" href="#/settings">Open Settings</a>') +
        "</div>" +
        '<p class="hero-meta">' +
          (d.aiConfigured ? "Groq AI configured" : "Groq AI not configured") +
          (typeof d.unreadNotifications === "number" && d.unreadNotifications > 0
            ? ' · <a href="#/notifications">' + esc(fmtNum(d.unreadNotifications)) + " unread notification" + (d.unreadNotifications === 1 ? "" : "s") + "</a>" : "") +
        "</p></section>" +
        '<section class="card approvals-card' + (pending > 0 ? " approvals-hot" : "") + '">' +
          sectionHead("check", "Pending approvals", "#/approvals", "Review") +
          '<p class="stat-num">' + num(pending) + "</p>" +
          (pending > 0
            ? '<p class="small muted">Waiting for your decision — nothing here publishes without you.</p>' +
              (pendingPreview.length
                ? '<ul class="preview-list">' + pendingPreview.map(function (i) {
                    return "<li>" + esc(i.title || i.topic || "Untitled post") +
                      ' <span class="muted small">· ' + esc(platformLabel(i.platforms)) + "</span></li>";
                  }).join("") + "</ul>"
                : "") +
              '<p class="mt"><a class="btn btn-primary" href="#/approvals">' + icon("check") + " Review approvals</a></p>"
            : '<p class="small muted">All clear. Promotions, pricing and sensitive posts will appear here for your approval.</p>') +
        "</section></div>" +
        (failed > 0
          ? '<div class="alert alert-error mb">' + icon("alert") + " <strong>" + esc(fmtNum(failed)) +
            " failed publication" + (failed === 1 ? "" : "s") + '.</strong> <a href="#/content">Open Content to inspect and retry.</a></div>'
          : "") +
        '<section class="card quick-actions mb"><h2 class="section-title">' + icon("sparkles") + ' Quick actions</h2><div class="row">' +
          '<a class="btn btn-primary" href="#/create">' + icon("sparkles") + ' Create content</a>' +
          '<a class="btn btn-coral" href="#/assistant">' + icon("assistant") + ' AI Assistant</a>' +
          '<a class="btn btn-ghost" href="#/calendar">' + icon("calendar") + ' Calendar</a>' +
          '<a class="btn btn-ghost" href="#/approvals">' + icon("check") + ' Approvals</a>' +
          '<a class="btn btn-ghost" href="#/analytics">' + icon("chart") + ' Analytics</a>' +
        "</div></section>" +
        '<div class="grid grid-2 mb">' +
        '<section>' + sectionHead("calendar", "Scheduled posts (" + num(scheduled) + ")", "#/calendar") +
          '<div class="list">' +
          (upcoming.length ? upcoming.slice(0, 5).map(function (i) { return contentCard(i, { actions: false }); }).join("")
            : emptyState("calendar", "Nothing scheduled", "Scheduled and approved posts will appear here.", '<p class="mt"><a class="btn btn-primary btn-sm" href="#/create">Create content</a></p>')) +
          "</div></section>" +
        '<section>' + sectionHead("content", "Published posts (" + num(published) + " total)", "#/content") +
          '<div class="list">' +
          (recentPublished.length ? recentPublished.slice(0, 3).map(function (i) { return contentCard(i, { actions: false }); }).join("")
            : emptyState("content", "Nothing published yet", "Published posts will appear here once Autopilot or you publish the first one.")) +
          "</div></section></div>" +
        '<div class="grid grid-3 dash-bottom">' +
        '<section class="card">' + sectionHead("accounts", "Connected accounts", "#/accounts", "Manage") +
          accountPill(fb) + "</section>" +
        '<section class="card">' + sectionHead("chart", "Engagement", "#/analytics", "Analytics") + engHtml + "</section>" +
        '<section class="card">' + sectionHead("bell", "Recent activity", "#/notifications", "Notifications") +
          (activity.length
            ? '<ul class="activity-list">' + activity.map(function (a) {
                return "<li><strong>" + esc(a.label) + "</strong> · " +
                  esc(a.item.title || a.item.topic || "Untitled post") +
                  '<br><span class="small muted">' + esc(platformLabel(a.item.platforms)) + " · " + esc(fmtDate(a.at)) + "</span></li>";
              }).join("") + "</ul>"
            : '<p class="small muted">No publishing activity yet. Scheduled and published posts will show here.</p>') +
        "</section></div>";
      var pauseBtn = $("#pauseResumeBtn");
      if (pauseBtn) {
        pauseBtn.addEventListener("click", async function () {
          busy(pauseBtn, true);
          try {
            await API.post(paused ? "/api/autopilot/resume" : "/api/autopilot/pause", {});
            toast(paused ? "Autopilot resumed." : "Autopilot paused.", "ok"); render();
          } catch (e) { toast(errMsg(e), "error"); busy(pauseBtn, false); }
        });
      }
    } catch (e) { pillForError(e); appEl.innerHTML = pageHead("Home", "Dashboard", "") + errorState(e, "dashboard"); bindRetry(appEl); }
  }
  function setAutopilotPill(stateName) {
    var pill = document.getElementById("autopilotPill");
    if (!pill) return;
    var map = {
      on: ["Autopilot: On", "pill pill-ok"],
      paused: ["Autopilot: Paused", "pill pill-warn"],
      off: ["Autopilot: Off", "pill pill-bad"],
      "not-connected": ["Autopilot: Not connected", "pill pill-muted"],
      error: ["Autopilot: Error", "pill pill-bad"]
    };
    var entry = map[stateName] || map.error;
    pill.textContent = entry[0]; pill.className = entry[1];
  }
  function updateAutopilotPill(ap) {
    if (!ap) { setAutopilotPill(API.isPlaceholder() ? "not-connected" : "error"); return; }
    if (ap.enabled === false) setAutopilotPill("off");
    else if (ap.paused) setAutopilotPill("paused");
    else setAutopilotPill("on");
  }
  function pillForError(e) {
    setAutopilotPill(API.isPlaceholder() || (e && e.status === 0) ? "not-connected" : "error");
  }

  /* ---------- create / edit content ---------- */
  async function viewCreate(params) {
    var editId = params.get("id");
    appEl.innerHTML = pageHead("Create", editId ? "Edit content" : "Create content",
      "Generate with AI, edit everything yourself, then save, submit for approval, or schedule.") + loading(editId ? "Loading post…" : "Preparing editor…");
    var existing = null, categories = CATEGORIES.slice();
    try {
      if (state.settings && asArray(state.settings.categories).length) {
        categories = asArray(state.settings.categories).filter(function (c) { return c && c.id; });
      }
      if (editId) {
        var existingRes = await API.get("/api/content/" + encodeURIComponent(editId));
        existing = (existingRes && existingRes.item) || existingRes;
      }
    } catch (e) {
      if (editId) { appEl.innerHTML = pageHead("Create", "Edit content", "") + errorState(e, "create"); bindRetry(appEl); return; }
    }
    var item = existing || {};
    var platforms = ["facebook"];
    appEl.innerHTML = pageHead("Create", editId ? "Edit content" : "Create content",
      "Promotions, pricing and sensitive posts are always held for your approval — Autopilot never bypasses that.") +
      '<div id="createAlert"></div><section class="card">' +
      '<label for="topic">Topic</label><input id="topic" placeholder="e.g. How consistent characters make AI stories believable" value="' + esc(item.topic || "") + '">' +
      '<div class="grid grid-3"><div><label for="category">Category</label><select id="category">' +
        categories.map(function (c) {
          var mode = String(c.mode || "").toUpperCase();
          return '<option value="' + esc(c.id) + '"' + (c.id === item.category ? " selected" : "") + ">" +
            esc(c.name || c.id) + (mode ? " (" + (mode === "AUTO" ? "auto" : "approval") + ")" : "") + "</option>";
        }).join("") + "</select></div>" +
      '<div><label>Platform</label><div class="check-row">' +
        '<span class="pill pill-teal">Facebook Page</span></div>' +
        '<p class="field-hint">Autopilot publishes to your Facebook Page.</p></div>' +
      '<div><label for="tone">Tone</label><select id="tone">' + TONES.map(function (t) { return "<option>" + esc(t) + "</option>"; }).join("") + "</select></div></div>" +
      '<div class="row mt"><button type="button" class="btn btn-coral" id="generateBtn">' + icon("sparkles") + ' Generate with AI</button>' +
      '<button type="button" class="btn btn-ghost" id="regenBtn" hidden>' + icon("refresh") + ' Regenerate</button></div>' +
      '<div id="repetition"></div>' +
      '<label for="title">Title</label><input id="title" placeholder="Post title" value="' + esc(item.title || "") + '">' +
      '<label for="caption">Caption</label><textarea id="caption" rows="7" placeholder="Write your caption, or generate one above and edit it here.">' + esc(item.caption || "") + "</textarea>" +
      '<label for="hashtags">Hashtags</label><input id="hashtags" placeholder="#AivoraTales #AICreator" value="' + esc(Array.isArray(item.hashtags) ? item.hashtags.join(" ") : (item.hashtags || "")) + '">' +
      '<label for="mediaRequirement">Media for this post</label><select id="mediaRequirement">' +
        [["none", "Text only / optional media"], ["image", "Image (Autopilot can generate it)"], ["video", "VIDEO REQUIRED — I will upload my video"]]
          .map(function (o) { return '<option value="' + o[0] + '"' + ((item.mediaRequirement || "none") === o[0] ? " selected" : "") + ">" + o[1] + "</option>"; }).join("") +
      '</select><p class="field-hint">Autopilot generates <strong>images only</strong> — never videos. ' +
      'Choose VIDEO REQUIRED and you will be notified to upload your own video; the post cannot publish without it.</p>' +
      '<div id="videoRequiredNote"></div>' +
      '<div id="selectedMediaPanel"></div>' +
      '<div class="row mt"><button type="button" class="btn btn-primary" id="chooseMediaBtn">' + icon("media") + ' Choose from Media Library</button></div>' +
      '<p class="field-hint">Pick an existing uploaded or generated image — or your own uploaded video for a VIDEO REQUIRED post. Autopilot never generates videos.</p>' +
      '<div class="grid grid-2"><div><label for="imageUrl">Image URL (optional)</label><input id="imageUrl" type="url" placeholder="https://…" value="' + esc(item.imageUrl || "") + '">' +
      '<p class="field-hint">Or generate a branded image below, or use Choose from Media Library above.</p><div id="imgPreview"></div>' +
      '<label for="imagePrompt">Generate image with AI</label><input id="imagePrompt" placeholder="e.g. Beginner creator designing a consistent AI character">' +
      '<p class="mt"><button type="button" class="btn btn-coral" id="genImageBtn">' + icon("sparkles") + ' Generate image</button></p>' +
      '<div id="genImageAlert"></div></div>' +
      '<div><label for="videoUrl">Video URL (optional)</label><input id="videoUrl" type="url" placeholder="https://…" value="' + esc(item.videoUrl || "") + '">' +
      '<label for="videoFile">…or upload your video</label><input id="videoFile" type="file" accept="video/*">' +
      '<p class="field-hint">Your video is stored in Supabase Storage and attached to this post. Save the post first if it is new.</p>' +
      '<div id="videoPreview"></div></div></div>' +
      '<label for="scheduleAt">Schedule for (optional, ' + esc(state.timezone) + ')</label><input id="scheduleAt" type="datetime-local" value="' + esc(localInputValue(item.scheduledAt)) + '">' +
      '<div class="row mt"><button type="button" class="btn btn-ghost" id="saveDraftBtn">Save draft</button>' +
      '<button type="button" class="btn btn-primary" id="submitBtn">Submit for approval</button>' +
      '<button type="button" class="btn btn-gold" id="scheduleBtn">Schedule</button>' +
      (editId ? '<button type="button" class="btn btn-danger" id="deleteBtn">Delete</button>' : "") + "</div>" +
      '<p class="field-hint">Saving never publishes. “Submit for approval” sends it to your Approvals queue; classification (auto vs approval) is decided by the Worker and shown on the post.</p></section>';

    function selectedPlatforms() { return ["facebook"]; }
    var attachedMediaId = item.mediaId || null;
    function payload() {
      return {
        title: $("#title").value.trim(), topic: $("#topic").value.trim(),
        category: $("#category").value, platforms: selectedPlatforms(),
        caption: $("#caption").value, hashtags: $("#hashtags").value.trim(),
        imageUrl: $("#imageUrl").value.trim(), videoUrl: $("#videoUrl").value.trim(),
        mediaRequirement: $("#mediaRequirement").value, mediaId: attachedMediaId
      };
    }
    function showVideoNote() {
      var req = $("#mediaRequirement").value;
      $("#videoRequiredNote").innerHTML = req === "video" && !$("#videoUrl").value.trim() && !attachedMediaId
        ? '<div class="alert alert-warn"><strong>VIDEO REQUIRED.</strong> You will be notified to upload your video. This post cannot be approved or published until you supply it.</div>' : "";
      var vid = safeUrl($("#videoUrl").value);
      $("#videoPreview").innerHTML = vid ? '<video src="' + esc(vid) + '" controls preload="metadata" playsinline style="width:100%;max-height:240px;border-radius:14px;margin-top:.6rem"></video>' : "";
    }
    $("#mediaRequirement").addEventListener("change", showVideoNote);
    $("#videoUrl").addEventListener("input", showVideoNote);
    showVideoNote();
    $("#genImageBtn").addEventListener("click", async function () {
      var prompt = $("#imagePrompt").value.trim() || $("#topic").value.trim() || $("#title").value.trim();
      if (!prompt) { toast("Describe the image first (or enter a topic).", "error"); $("#imagePrompt").focus(); return; }
      var btn = this; busy(btn, true, "Generating image…");
      $("#genImageAlert").innerHTML = "";
      try {
        var res = await API.post("/api/media/generate-image", { prompt: prompt, postId: editId || undefined });
        var media = res.item || {};
        attachedMediaId = media.id || attachedMediaId;
        if (media.previewUrl || media.url) $("#imageUrl").value = media.previewUrl || media.url;
        if ($("#mediaRequirement").value === "none") $("#mediaRequirement").value = "image";
        showImagePreview(); showVideoNote();
        toast(editId ? "Image generated, stored and attached to this post." : "Image generated and stored — it will attach when you save.", "ok");
      } catch (e) {
        $("#genImageAlert").innerHTML = '<div class="alert ' + (e.status === 503 ? "alert-warn" : "alert-error") + '">' +
          esc(errMsg(e)) + (e.status === 503 ? ' See <a href="#/settings">Settings</a> and the Supabase setup guide.' : "") + "</div>";
      } finally { busy(btn, false); }
    });
    $("#videoFile").addEventListener("change", async function () {
      var file = this.files && this.files[0];
      if (!file) return;
      if (!editId) { toast("Save the post first, then edit it to upload your video — or upload from the Media library.", "error"); return; }
      var form = new FormData(); form.append("file", file); form.append("postId", editId);
      toast("Uploading your video…");
      try {
        var res = await API.upload("/api/media/upload", form);
        attachedMediaId = (res.item && res.item.id) || attachedMediaId;
        if (res.post && res.post.videoUrl) $("#videoUrl").value = res.post.videoUrl;
        else if (res.item && (res.item.previewUrl || res.item.url)) $("#videoUrl").value = res.item.previewUrl || res.item.url;
        showVideoNote();
        toast("Video uploaded and attached. Preview it above before approval or scheduling.", "ok");
      } catch (e) { toast(errMsg(e), "error"); }
    });
    function showImagePreview() {
      var url = safeUrl($("#imageUrl").value);
      $("#imgPreview").innerHTML = url ? '<img src="' + esc(url) + '" alt="Image preview" style="width:100%;max-height:220px;object-fit:cover;border-radius:14px;margin-top:.6rem">' : "";
    }
    $("#imageUrl").addEventListener("input", showImagePreview); showImagePreview();
    var attachedMedia = null;
    function renderSelectedMedia() {
      var panel = $("#selectedMediaPanel");
      if (!attachedMediaId) { panel.innerHTML = ""; return; }
      var m = attachedMedia || {};
      var url = safeUrl(m.previewUrl || m.url || (m.mediaType === "video" ? $("#videoUrl").value : $("#imageUrl").value));
      panel.innerHTML = '<section class="selected-media" aria-label="Selected media">' +
        (url && m.mediaType === "video"
          ? '<video src="' + esc(url) + '" controls preload="metadata" playsinline></video>'
          : url ? '<img src="' + esc(url) + '" alt="' + esc(m.filename || "Selected image") + '">'
          : '<div class="thumb-placeholder">' + icon(m.mediaType === "video" ? "video" : "media") + "</div>") +
        '<div class="selected-media-meta"><strong>' + esc(m.filename || "Attached media") + "</strong>" +
        '<p class="small muted">' + esc(m.mediaType || "image") + " · from your Media Library · attached to this post</p>" +
        '<div class="row mt"><button type="button" class="btn btn-ghost btn-sm" id="replaceMediaBtn">Replace</button>' +
        '<button type="button" class="btn btn-danger btn-sm" id="removeMediaBtn">Remove</button></div></div></section>';
      $("#replaceMediaBtn").addEventListener("click", openMediaPicker);
      $("#removeMediaBtn").addEventListener("click", function () {
        attachedMediaId = null; attachedMedia = null;
        renderSelectedMedia(); showVideoNote();
        toast("Media removed from this post. It stays in your Media Library.", "ok");
      });
    }
    function attachLibraryMedia(m, previewUrl) {
      attachedMediaId = m.id;
      attachedMedia = Object.assign({}, m, { previewUrl: previewUrl || m.previewUrl || m.url });
      if (m.mediaType === "video") {
        $("#mediaRequirement").value = "video";
        if (previewUrl || m.url) $("#videoUrl").value = previewUrl || m.url;
      } else {
        if ($("#mediaRequirement").value === "none") $("#mediaRequirement").value = "image";
        if (previewUrl || m.url) $("#imageUrl").value = previewUrl || m.url;
        showImagePreview();
      }
      renderSelectedMedia(); showVideoNote();
      toast("Media attached — it will be preserved when you save or schedule.", "ok");
    }
    async function openMediaPicker() {
      openModal('<div class="row-between"><h2>Choose from Media Library</h2>' +
        '<button type="button" class="btn btn-ghost btn-sm" data-close-btn>Close</button></div>' +
        '<label class="search-box">' + icon("search") +
        '<input id="pickerSearch" type="search" placeholder="Search filename" aria-label="Search media library"></label>' +
        '<div id="pickerBody" class="mt">' + loading("Loading your media…") + "</div>");
      var root = document.getElementById("modalRoot");
      $all("[data-close-btn]", root).forEach(function (x) { x.addEventListener("click", closeModal); });
      var items = [];
      try {
        var res = await API.get("/api/media?limit=200");
        items = asArray(res.items || res.media || res).filter(function (m) {
          return m && m.id && m.uploadStatus !== "failed" && m.generationStatus !== "failed";
        });
      } catch (e) {
        $("#pickerBody", root).innerHTML = '<div class="alert alert-error">' + esc(errMsg(e)) + "</div>";
        return;
      }
      function drawPicker() {
        var q = ($("#pickerSearch", root).value || "").trim().toLowerCase();
        var shown = items.filter(function (m) {
          return !q || String(m.filename || "").toLowerCase().indexOf(q) !== -1;
        });
        $("#pickerBody", root).innerHTML = shown.length
          ? '<div class="picker-grid">' + shown.map(function (m) {
              var url = safeUrl(m.previewUrl || m.url);
              return '<button type="button" class="picker-item" data-pick="' + esc(m.id) + '" aria-label="Preview ' + esc(m.filename || "media") + '">' +
                (url && m.mediaType === "video"
                  ? '<video src="' + esc(url) + '" preload="metadata" playsinline muted></video>'
                  : url ? '<img src="' + esc(url) + '" alt="" loading="lazy">'
                  : '<span class="thumb-placeholder">' + icon(m.mediaType === "video" ? "video" : "media") + "</span>") +
                '<span class="picker-name">' + esc(m.filename || "Untitled media") + "</span>" +
                '<span class="small muted">' + esc(m.mediaType || "image") +
                (m.createdAt ? " · " + esc(fmtDate(m.createdAt)) : "") + "</span></button>";
            }).join("") + "</div>"
          : emptyState("media", items.length ? "Nothing matches" : "Your Media Library is empty",
              items.length ? "Try another search." : "Upload or generate media in the Media Library first, then choose it here.");
        $all("[data-pick]", root).forEach(function (b) {
          b.addEventListener("click", function () {
            var m = items.filter(function (x) { return String(x.id) === b.getAttribute("data-pick"); })[0];
            if (m) previewPickerMedia(m, items);
          });
        });
      }
      $("#pickerSearch", root).addEventListener("input", drawPicker);
      drawPicker();
    }
    async function previewPickerMedia(m, items) {
      var root = document.getElementById("modalRoot");
      var url = safeUrl(m.previewUrl || m.url);
      try {
        var r = await API.get("/api/media/" + encodeURIComponent(m.id) + "/url");
        if (r.url) url = r.url;
      } catch (e) { /* fall back to list preview */ }
      openModal('<div class="row-between"><h2>' + esc(m.filename || "Media preview") + "</h2></div>" +
        (url && m.mediaType === "video"
          ? '<video class="preview" src="' + esc(url) + '" controls preload="metadata" playsinline></video>'
          : url ? '<img class="preview" src="' + esc(url) + '" alt="' + esc(m.filename || "Media") + '">'
          : '<div class="alert alert-warn">No preview available for this item.</div>') +
        '<p class="small muted mt">' + esc(m.mediaType || "image") +
        (m.createdAt ? " · " + esc(fmtDate(m.createdAt)) : "") + "</p>" +
        '<div class="row mt"><button type="button" class="btn btn-ghost" id="pickerBackBtn">Back</button>' +
        '<button type="button" class="btn btn-primary" id="pickerSelectBtn">Select this ' +
        esc(m.mediaType === "video" ? "video" : "image") + "</button></div>");
      $("#pickerBackBtn", root).addEventListener("click", openMediaPicker);
      $("#pickerSelectBtn", root).addEventListener("click", function () {
        closeModal(); attachLibraryMedia(m, url);
      });
    }
    $("#chooseMediaBtn").addEventListener("click", openMediaPicker);
    if (attachedMediaId) {
      API.get("/api/media?limit=200").then(function (res) {
        var found = asArray(res.items || res.media || res).filter(function (m) {
          return String(m.id) === String(attachedMediaId);
        })[0];
        if (found) attachedMedia = found;
        renderSelectedMedia();
      }).catch(function () { renderSelectedMedia(); });
    }


    async function generate(btn) {
      var topic = $("#topic").value.trim();
      if (!topic) { toast("Enter a topic first.", "error"); $("#topic").focus(); return; }
      if (!selectedPlatforms().length) { toast("Choose at least one platform.", "error"); return; }
      busy(btn, true, "Generating…");
      $("#createAlert").innerHTML = "";
      try {
        var res = await API.post("/api/ai/generate", {
          topic: topic, category: $("#category").value, platforms: selectedPlatforms(), tone: $("#tone").value
        });
        if (res.title) $("#title").value = res.title;
        if (res.caption) $("#caption").value = res.caption;
        if (res.hashtags) $("#hashtags").value = Array.isArray(res.hashtags) ? res.hashtags.join(" ") : res.hashtags;
        $("#regenBtn").hidden = false;
        var rep = res.repetition || {};
        var similar = asArray(rep.similar);
        $("#repetition").innerHTML = (rep.warning || similar.length)
          ? '<div class="alert alert-warn"><strong>Repetition check:</strong> ' + esc(rep.warning || "This looks similar to recent content.") +
            (similar.length ? "<ul>" + similar.map(function (s) {
              return "<li>" + esc(typeof s === "string" ? s : (s.title || s.topic || s.caption || "Similar post")) +
                (s && s.publishedAt ? " · " + esc(fmtDate(s.publishedAt)) : "") + "</li>";
            }).join("") + "</ul>" : "") + "</div>"
          : '<div class="alert alert-ok">Repetition check: no similar recent content reported.</div>';
        toast("Draft generated — review and edit before saving.", "ok");
      } catch (e) {
        if (e.error === "ai_not_configured" || e.status === 503) {
          $("#createAlert").innerHTML = '<div class="alert alert-warn"><strong>AI is not configured yet.</strong> ' +
            esc(errMsg(e)) + ' <a href="#/settings">Set up Groq (see Settings)</a> — or write the caption yourself below; saving, approval and scheduling still work.</div>';
        } else { $("#createAlert").innerHTML = '<div class="alert alert-error">' + esc(errMsg(e)) + "</div>"; }
      } finally { busy(btn, false); }
    }
    $("#generateBtn").addEventListener("click", function () { generate(this); });
    $("#regenBtn").addEventListener("click", function () { generate(this); });

    async function save(btn) {
      if (!selectedPlatforms().length) { toast("Choose at least one platform.", "error"); return null; }
      if (!$("#caption").value.trim() && !$("#topic").value.trim()) { toast("Add a topic or caption first.", "error"); return null; }
      busy(btn, true, "Saving…");
      try {
        var saved = editId
          ? await API.put("/api/content/" + encodeURIComponent(editId), payload())
          : await API.post("/api/content", payload());
        return (saved && saved.item) || saved || { id: editId };
      } catch (e) { toast(errMsg(e), "error"); return null; }
      finally { busy(btn, false); }
    }
    $("#saveDraftBtn").addEventListener("click", async function () {
      var saved = await save(this);
      if (saved) { toast("Draft saved.", "ok"); location.hash = "#/content"; }
    });
    $("#submitBtn").addEventListener("click", async function () {
      var saved = await save(this);
      if (!saved || !saved.id) { if (saved) toast("Saved, but no post id was returned to submit.", "error"); return; }
      try {
        await API.post("/api/content/" + encodeURIComponent(saved.id) + "/submit", {});
        toast("Submitted — find it in Approvals.", "ok"); location.hash = "#/approvals";
      } catch (e) { toast(errMsg(e), "error"); }
    });
    $("#scheduleBtn").addEventListener("click", async function () {
      var when = $("#scheduleAt").value;
      if (!when) { toast("Choose a schedule date and time first.", "error"); $("#scheduleAt").focus(); return; }
      var saved = await save(this);
      if (!saved || !saved.id) { if (saved) toast("Saved, but no post id was returned to schedule.", "error"); return; }
      try {
        await API.post("/api/content/" + encodeURIComponent(saved.id) + "/schedule",
          { scheduledAt: new Date(when).toISOString() });
        toast("Scheduled for " + fmtDate(new Date(when).toISOString()) + ".", "ok"); location.hash = "#/calendar";
      } catch (e) { toast(errMsg(e), "error"); }
    });
    var del = $("#deleteBtn");
    if (del) del.addEventListener("click", async function () {
      if (!confirmAction("Delete this post permanently?")) return;
      try { await API.del("/api/content/" + encodeURIComponent(editId)); toast("Deleted.", "ok"); location.hash = "#/content"; }
      catch (e) { toast(errMsg(e), "error"); }
    });
  }

  /* ---------- content list + approvals ---------- */
  async function fetchContent() {
    var res = await API.get("/api/content?limit=200");
    return asArray(res.items || res.content || res);
  }
  async function viewContent() {
    appEl.innerHTML = pageHead("Content", "All content", "", '<a class="btn btn-primary" href="#/create">' + icon("sparkles") + ' Create</a>') + loading("Loading content…");
    try {
      var items = await fetchContent();
      var filters = ["all", "draft", "pending_approval", "approved", "scheduled", "publishing", "published", "failed", "rejected", "cancelled"];
      appEl.innerHTML = pageHead("Content", "All content", items.length + " post(s) returned by the API.",
        '<a class="btn btn-primary" href="#/create">' + icon("sparkles") + ' Create</a>') +
        '<div class="tabs" role="tablist">' + filters.map(function (f, i) {
          return '<button type="button" class="tab' + (i === 0 ? " active" : "") + '" data-filter="' + f + '">' +
            esc(f === "all" ? "All" : f.replace(/_/g, " ")) + "</button>";
        }).join("") + '</div><div class="list" id="contentList"></div>';
      function draw(filter) {
        var shown = filter === "all" ? items : items.filter(function (i) {
          return String(i.status || "").toLowerCase().replace(/[\s-]+/g, "_") === filter;
        });
        var list = $("#contentList");
        list.innerHTML = shown.length ? shown.map(function (i) { return contentCard(i); }).join("")
          : emptyState("content", "Nothing here", filter === "all" ? "No content yet. Create your first post." : "No posts with this status.",
              '<p class="mt"><a class="btn btn-primary btn-sm" href="#/create">Create content</a></p>');
        var byId = {}; shown.forEach(function (i) { byId[i.id] = i; });
        bindContentActions(list, byId, viewContent);
      }
      $all("[data-filter]").forEach(function (tab) {
        tab.addEventListener("click", function () {
          $all("[data-filter]").forEach(function (t) { t.classList.remove("active"); });
          tab.classList.add("active"); draw(tab.getAttribute("data-filter"));
        });
      });
      draw("all");
    } catch (e) { appEl.innerHTML = pageHead("Content", "All content", "") + errorState(e, "content"); bindRetry(appEl); }
  }
  async function viewApprovals() {
    appEl.innerHTML = pageHead("Approvals", "Approval queue",
      "Promotions, pricing and sensitive content always wait here. Nothing in this queue publishes without you.") + loading("Loading approval queue…");
    try {
      var approvalRes = await API.get("/api/content?status=PENDING_APPROVAL&limit=200");
      var items = asArray(approvalRes.items || approvalRes.content || approvalRes);
      appEl.innerHTML = pageHead("Approvals", "Approval queue",
        "Promotions, pricing and sensitive content always wait here. Nothing in this queue publishes without you.") +
        (items.length
          ? '<p class="muted mb">' + items.length + " post(s) waiting for your decision.</p><div class=\"list\" id=\"approvalList\">" +
            items.map(function (i) { return contentCard(i, { approval: true }); }).join("") + "</div>"
          : emptyState("check", "Queue is clear", "No posts are waiting for approval right now.",
              '<p class="mt"><a class="btn btn-primary btn-sm" href="#/create">Create content</a></p>'));
      state.pendingApprovals = items.length; updateApprovalsBadge();
      var byId = {}; items.forEach(function (i) { byId[i.id] = i; });
      bindContentActions(appEl, byId, viewApprovals);
    } catch (e) { appEl.innerHTML = pageHead("Approvals", "Approval queue", "") + errorState(e, "approvals"); bindRetry(appEl); }
  }

  /* ---------- calendar ---------- */
  function itemDate(item) {
    var v = item.scheduledAt || item.publishedAt || item.createdAt;
    var d = v ? new Date(v) : null;
    return d && !isNaN(d.getTime()) ? d : null;
  }
  function sameDay(a, b) { return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }
  function statusColour(status) {
    var s = String(status || "").toLowerCase();
    if (/publish/.test(s) && !/publishing/.test(s)) return "background:rgba(30,142,110,.18);color:#14634C";
    if (/schedul|approved/.test(s)) return "background:rgba(21,158,170,.2);color:#0B5F68";
    if (/pending|awaiting|approval/.test(s)) return "background:rgba(242,213,138,.6);color:#8A5E10";
    if (/fail/.test(s)) return "background:rgba(192,57,43,.14);color:#C0392B";
    if (/cancel|reject/.test(s)) return "background:rgba(73,54,74,.14);color:#7A6879";
    return "background:rgba(229,139,115,.25);color:#A34A32";
  }
  async function viewCalendar() {
    appEl.innerHTML = pageHead("Calendar", "Content calendar", "") + loading("Loading calendar…");
    var items, planSlots = [];
    try {
      items = await fetchContent();
      var planRes = await API.get("/api/strategy/plan").catch(function () { return null; });
      planSlots = planRes ? asArray(planRes.plan) : [];
    }
    catch (e) { appEl.innerHTML = pageHead("Calendar", "Content calendar", "") + errorState(e, "calendar"); bindRetry(appEl); return; }
    var byId = {}; items.forEach(function (i) { byId[i.id] = i; });
    var cursor = state.calCursor, mode = state.calMode, today = new Date();

    function eventsOn(day) {
      return items.filter(function (i) { var d = itemDate(i); return d && sameDay(d, day); })
        .sort(function (a, b) { return itemDate(a) - itemDate(b); });
    }
    function eventBtn(i) {
      var d = itemDate(i);
      var time = d ? d.toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit" }) : "";
      return '<button type="button" class="cal-event" style="' + statusColour(i.status) + '" data-cal-id="' + esc(i.id) +
        '" title="' + esc((i.title || i.topic || "Post") + " · " + (i.status || "")) + '">' +
        esc(time + " " + ((i.waitingForVideo || i.mediaStatus === "waiting_for_video") ? "VIDEO REQUIRED · " : "") +
          (i.title || i.topic || "Untitled")) + "</button>";
    }
    var title = cursor.toLocaleDateString("en-GB", { month: "long", year: "numeric" });
    if (mode === "day") title = cursor.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    var body = "";
    if (mode === "month") {
      var first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
      var start = new Date(first); start.setDate(first.getDate() - ((first.getDay() + 6) % 7));
      body = '<div class="cal-grid">' + ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(function (d) {
        return '<div class="cal-dow">' + d + "</div>";
      }).join("");
      for (var n = 0; n < 42; n++) {
        var day = new Date(start); day.setDate(start.getDate() + n);
        body += '<div class="cal-day' + (sameDay(day, today) ? " today" : "") +
          (day.getMonth() !== cursor.getMonth() ? " other-month" : "") + '"><span class="cal-date">' + day.getDate() + "</span>" +
          eventsOn(day).map(eventBtn).join("") + "</div>";
      }
      body += "</div>";
      body = '<div class="cal-scroll">' + body + "</div>";
    } else if (mode === "week") {
      var monday = new Date(cursor); monday.setDate(cursor.getDate() - ((cursor.getDay() + 6) % 7));
      title = "Week of " + monday.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
      body = '<div class="week-grid">';
      for (var w = 0; w < 7; w++) {
        var wd = new Date(monday); wd.setDate(monday.getDate() + w);
        body += '<div class="week-col' + (sameDay(wd, today) ? " today" : "") + '"><div class="cal-dow">' +
          wd.toLocaleDateString("en-GB", { weekday: "short" }) + '</div><div class="cal-date" style="text-align:center">' + wd.getDate() + "</div>" +
          eventsOn(wd).map(eventBtn).join("") + "</div>";
      }
      body += "</div>";
      body = '<div class="cal-scroll">' + body + "</div>";
    } else {
      var dayItems = eventsOn(cursor);
      body = dayItems.length ? '<div class="list">' + dayItems.map(function (i) { return contentCard(i); }).join("") + "</div>"
        : emptyState("calendar", "Nothing on this day", "No posts are scheduled, published or created on this date.",
            '<p class="mt"><a class="btn btn-primary btn-sm" href="#/create">Create content</a></p>');
    }
    var cursorDate = cursor.getFullYear() + "-" + String(cursor.getMonth() + 1).padStart(2, "0") + "-" + String(cursor.getDate()).padStart(2, "0");
    var daySlots = ["morning", "afternoon", "night"].map(function (slotName) {
      var found = planSlots.filter(function (x) { return x.planDate === cursorDate && x.slot === slotName; })[0];
      var label = slotName.charAt(0).toUpperCase() + slotName.slice(1);
      if (!found) {
        return '<div class="card slot-card"><strong>' + label + '</strong><p class="small muted">No planned post</p></div>';
      }
      var slotStatus = found.contentStatus || found.status;
      return '<div class="card slot-card" style="' + statusColour(slotStatus) + '"><strong>' + label + " · " +
        esc(new Date(found.scheduledAt).toLocaleTimeString("en-GB", { timeZone: state.timezone, hour: "numeric", minute: "2-digit" })) +
        '</strong><p class="small">' + esc(found.topic || found.contentTitle || "Planned post") + "</p>" +
        '<p class="small muted">' + esc(String(slotStatus || "").replace(/_/g, " ")) +
        (found.contentType ? " · " + esc(found.contentType) : "") +
        (formatLabel(found) ? " · " + esc(formatLabel(found)) : "") + "</p></div>";
    }).join("");
    var slotStrip = '<section class="mb"><h2 class="section-title">' + icon("sparkles") +
      " Daily slots · " + esc(cursor.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })) +
      ' <span class="small muted">(' + esc(state.timezone) + ')</span></h2><div class="grid grid-3">' + daySlots + "</div></section>";
    appEl.innerHTML = pageHead("Calendar", "Content calendar",
      "Times shown in " + state.timezone + ". Tap a post to preview and act on it.",
      '<a class="btn btn-primary" href="#/create">' + icon("sparkles") + ' Create</a>') +
      slotStrip +
      '<div class="row-between mb"><div class="row"><button type="button" class="btn btn-ghost btn-sm" id="calPrev" aria-label="Previous">' + icon("prev") + '</button>' +
      '<button type="button" class="btn btn-ghost btn-sm" id="calToday">Today</button>' +
      '<button type="button" class="btn btn-ghost btn-sm" id="calNext" aria-label="Next">' + icon("next") + '</button>' +
      "<strong>" + esc(title) + '</strong></div><div class="tabs" style="margin:0">' +
      ["day", "week", "month"].map(function (m) {
        return '<button type="button" class="tab' + (mode === m ? " active" : "") + '" data-cal-mode="' + m + '">' +
          m.charAt(0).toUpperCase() + m.slice(1) + "</button>";
      }).join("") + "</div></div>" + body +
      '<div class="legend"><span><i style="background:rgba(242,213,138,.8)"></i>Pending approval</span>' +
      '<span><i style="background:rgba(21,158,170,.45)"></i>Scheduled / approved</span>' +
      '<span><i style="background:rgba(30,142,110,.4)"></i>Published</span>' +
      '<span><i style="background:rgba(229,139,115,.5)"></i>Draft</span>' +
      '<span><i style="background:rgba(192,57,43,.35)"></i>Failed</span>' +
      '<span><i style="background:rgba(73,54,74,.3)"></i>Cancelled / rejected</span></div>' +
      (items.length ? "" : '<div class="alert alert-info">No content yet — create a post and schedule it to see it here.</div>');
    function shift(dir) {
      var d = new Date(state.calCursor);
      if (mode === "month") d.setMonth(d.getMonth() + dir);
      else d.setDate(d.getDate() + dir * (mode === "week" ? 7 : 1));
      state.calCursor = d; viewCalendar();
    }
    $("#calPrev").addEventListener("click", function () { shift(-1); });
    $("#calNext").addEventListener("click", function () { shift(1); });
    $("#calToday").addEventListener("click", function () { state.calCursor = new Date(); viewCalendar(); });
    $all("[data-cal-mode]").forEach(function (b) {
      b.addEventListener("click", function () { state.calMode = b.getAttribute("data-cal-mode"); viewCalendar(); });
    });
    $all("[data-cal-id]").forEach(function (b) {
      b.addEventListener("click", function () { previewContent(byId[b.getAttribute("data-cal-id")], viewCalendar); });
    });
    bindContentActions(appEl, byId, viewCalendar);
  }

  /* ---------- media library ---------- */
  async function viewMedia() {
    appEl.innerHTML = pageHead("Media", "Media library",
      "Autopilot generates images only. Videos are always uploaded by you.") + loading("Loading media…");
    var items = [], loadError = null, storage = {};
    try {
      var res = await API.get("/api/media?limit=200");
      items = asArray(res.items || res.media || res);
      storage = res.storage || {};
    } catch (e) { loadError = e; }
    var filter = "all", query = "";
    appEl.innerHTML = pageHead("Media", "Media library",
      "Generated and uploaded images, plus your videos — stored in Supabase Storage. Autopilot never generates videos.") +
      '<div id="mediaAlert"></div>' +
      (storage.configured === false
        ? '<div class="alert alert-warn"><strong>Supabase Storage is not configured yet.</strong> ' +
          "Uploads and AI image generation will say so honestly until SUPABASE_URL and the " +
          "SUPABASE_SERVICE_ROLE_KEY Worker secret are set (see the Supabase setup guide). " +
          "Registering a public URL still works.</div>" : "") +
      '<div class="grid grid-2 mb">' +
      '<section class="card"><h2>' + icon("upload") + ' Upload media</h2><form id="mediaUploadForm">' +
      '<label for="mediaFile">Image or your video file</label><input id="mediaFile" type="file" accept="image/*,video/*" required>' +
      '<p class="field-hint">From your phone or computer. Stored privately in Supabase; previews and Meta publishing use signed URLs.</p>' +
      '<p class="mt"><button type="submit" class="btn btn-coral" id="mediaUploadBtn">Upload</button></p></form></section>' +
      '<section class="card"><h2>' + icon("sparkles") + ' Generate image</h2><form id="mediaGenForm">' +
      '<label for="genPrompt">Image brief</label><input id="genPrompt" placeholder="e.g. Educational graphic: 3 steps to a consistent AI character">' +
      '<p class="field-hint">Branded AIVORA colours are applied automatically. Images only — never video.</p>' +
      '<p class="mt"><button type="submit" class="btn btn-primary" id="mediaGenBtn">Generate image</button></p></form></section></div>' +
      '<section class="card mb"><h2>Register a public URL</h2><form id="mediaUrlForm">' +
      '<label for="mediaUrl">Public URL</label><input id="mediaUrl" type="url" required placeholder="https://…/image.jpg">' +
      '<div class="grid grid-2"><div><label for="mediaType">Type</label><select id="mediaType"><option value="image">Image</option><option value="video">Video</option></select></div>' +
      '<div><label for="mediaName">Name (optional)</label><input id="mediaName" placeholder="e.g. Mama Bisi cover"></div></div>' +
      '<p class="mt"><button type="submit" class="btn btn-ghost" id="mediaAddBtn">Add to library</button></p></form></section>' +
      '<div class="row-between mb"><div class="tabs" style="margin:0" role="tablist">' +
      [["all", "All"], ["generated", "Generated images"], ["uploaded-images", "Uploaded images"], ["videos", "Videos"]]
        .map(function (f, i) {
          return '<button type="button" class="tab' + (i === 0 ? " active" : "") + '" data-media-filter="' + f[0] + '">' + f[1] + "</button>";
        }).join("") + "</div>" +
      '<label class="search-box">' + icon("search") +
      '<input id="mediaSearch" type="search" placeholder="Search filename or prompt" aria-label="Search media"></label></div>' +
      '<div id="mediaGrid"></div>';
    bindRetry(appEl);

    function matches(m) {
      var isVideo = m.mediaType === "video";
      if (filter === "generated" && !(m.source === "generated" && !isVideo)) return false;
      if (filter === "uploaded-images" && !(m.source === "upload" && !isVideo)) return false;
      if (filter === "videos" && !isVideo) return false;
      if (query) {
        var hay = ((m.filename || "") + " " + (m.generationPrompt || "")).toLowerCase();
        if (hay.indexOf(query) === -1) return false;
      }
      return true;
    }
    function mediaCard(m) {
      var url = safeUrl(m.previewUrl || m.url);
      var isVideo = m.mediaType === "video";
      var sourceLabel = m.source === "generated" ? "Generated image"
        : m.source === "upload" ? (isVideo ? "Your uploaded video" : "Uploaded image") : "Public URL";
      var usage = asArray(m.usedBy);
      return '<article class="card media-card">' +
        (url && isVideo ? '<video src="' + esc(url) + '" controls preload="metadata" playsinline></video>'
          : url ? '<img src="' + esc(url) + '" alt="' + esc(m.filename || "Media") + '" loading="lazy">'
          : '<div class="thumb-placeholder" style="height:150px;display:grid;place-items:center">' + icon(isVideo ? "video" : "media") + "</div>") +
        '<p class="item-title mt">' + esc(m.filename || "Untitled media") + "</p>" +
        '<p class="small"><span class="pill ' + (m.source === "generated" ? "pill-teal" : "pill-muted") + '">' + esc(sourceLabel) + "</span> " +
        (m.uploadStatus === "failed" ? '<span class="pill pill-bad">Upload failed — replace to retry</span>' : "") +
        (m.generationStatus === "failed" ? '<span class="pill pill-bad">Generation failed</span>' : "") + "</p>" +
        '<p class="small muted">' + esc(m.mediaType || "") +
          (m.sizeBytes ? " · " + esc(Math.max(1, Math.round(m.sizeBytes / 1024)).toLocaleString()) + " KB" : "") +
          (m.createdAt ? " · " + esc(fmtDate(m.createdAt)) : "") + "</p>" +
        (m.generationPrompt ? '<p class="small muted clamp">' + esc(m.generationPrompt) + "</p>" : "") +
        (m.error ? '<div class="alert alert-error">' + esc(m.error) + "</div>" : "") +
        '<p class="small">' + (usage.length
          ? "Used by: " + usage.map(function (u) {
              return '<a href="#/create?id=' + encodeURIComponent(u.id) + '">' + esc(u.title) + "</a> (" + esc(String(u.status || "").replace(/_/g, " ")) + ")";
            }).join(", ")
          : '<span class="muted">Not attached to a post yet.</span>') + "</p>" +
        '<div class="row mt">' +
        '<button type="button" class="btn btn-ghost btn-sm" data-media-preview="' + esc(m.id) + '">' + icon("eye") + " Preview</button>" +
        '<label class="btn btn-ghost btn-sm">' + icon("refresh") + " Replace" +
        '<input type="file" accept="image/*,video/*" hidden data-media-replace="' + esc(m.id) + '"></label>' +
        '<button type="button" class="btn btn-danger btn-sm" data-media-delete="' + esc(m.id) + '">' + icon("trash") + " Delete</button></div></article>";
    }
    function draw() {
      var grid = $("#mediaGrid");
      if (loadError) { grid.innerHTML = errorState(loadError, "media"); bindRetry(grid); return; }
      var shown = items.filter(matches);
      grid.innerHTML = shown.length
        ? '<div class="media-grid">' + shown.map(mediaCard).join("") + "</div>"
        : emptyState("media", items.length ? "Nothing matches" : "No media yet",
            items.length ? "Try another filter or search." :
              "Generate a branded image, upload your own image or video, or register a public URL.");
      bindCards(grid);
    }
    function bindCards(root) {
      var byId = {}; items.forEach(function (m) { byId[m.id] = m; });
      $all("[data-media-preview]", root).forEach(function (b) {
        b.addEventListener("click", async function () {
          var m = byId[b.getAttribute("data-media-preview")];
          var url = safeUrl(m.previewUrl || m.url);
          try {
            var r = await API.get("/api/media/" + encodeURIComponent(m.id) + "/url");
            if (r.url) url = r.url;
          } catch (e) { /* fall back to list preview */ }
          openModal('<div class="row-between"><h2>' + esc(m.filename || "Media preview") + "</h2></div>" +
            (url && m.mediaType === "video"
              ? '<video class="preview" src="' + esc(url) + '" controls preload="metadata" playsinline></video>'
              : url ? '<img class="preview" src="' + esc(url) + '" alt="' + esc(m.filename || "Media") + '">'
              : '<div class="alert alert-warn">No preview available — the upload may have failed. Use Replace to retry.</div>') +
            '<p class="small muted mt">' + esc(m.source || "") + " · " + esc(m.mediaType || "") +
            (m.storagePath ? " · " + esc(m.storagePath) : "") + "</p>" +
            '<div class="row mt"><button type="button" class="btn btn-ghost btn-sm" data-close-btn>Close</button></div>');
          $all("[data-close-btn]", document.getElementById("modalRoot")).forEach(function (x) {
            x.addEventListener("click", closeModal);
          });
        });
      });
      $all("[data-media-replace]", root).forEach(function (input) {
        input.addEventListener("change", async function () {
          var file = input.files && input.files[0];
          if (!file) return;
          var form = new FormData(); form.append("file", file);
          toast("Replacing media…");
          try {
            await API.upload("/api/media/" + encodeURIComponent(input.getAttribute("data-media-replace")) + "/replace", form);
            toast("Media replaced. Posts using it now point to the new file.", "ok"); viewMedia();
          } catch (e) { toast(errMsg(e), "error"); }
        });
      });
      $all("[data-media-delete]", root).forEach(function (b) {
        b.addEventListener("click", async function () {
          var m = byId[b.getAttribute("data-media-delete")];
          var used = asArray(m.usedBy).length;
          if (!confirmAction("Delete this media item?" + (used ? " It is attached to " + used + " post(s), which will lose this media (a VIDEO REQUIRED post will wait for a new upload)." : ""))) return;
          try {
            await API.del("/api/media/" + encodeURIComponent(m.id));
            toast("Deleted.", "ok"); viewMedia();
          } catch (e) { toast(errMsg(e), "error"); }
        });
      });
    }
    $all("[data-media-filter]").forEach(function (tab) {
      tab.addEventListener("click", function () {
        $all("[data-media-filter]").forEach(function (t) { t.classList.remove("active"); });
        tab.classList.add("active"); filter = tab.getAttribute("data-media-filter"); draw();
      });
    });
    $("#mediaSearch").addEventListener("input", function () { query = this.value.trim().toLowerCase(); draw(); });
    $("#mediaUrlForm").addEventListener("submit", async function (e) {
      e.preventDefault();
      var btn = $("#mediaAddBtn"); busy(btn, true, "Adding…");
      try {
        await API.post("/api/media", { url: $("#mediaUrl").value.trim(), mediaType: $("#mediaType").value, filename: $("#mediaName").value.trim() });
        toast("Media added.", "ok"); viewMedia();
      } catch (err) { toast(errMsg(err), "error"); busy(btn, false); }
    });
    $("#mediaUploadForm").addEventListener("submit", async function (e) {
      e.preventDefault();
      var file = $("#mediaFile").files[0];
      if (!file) { toast("Choose a file first.", "error"); return; }
      var btn = $("#mediaUploadBtn"); busy(btn, true, "Uploading…");
      var form = new FormData(); form.append("file", file);
      try {
        await API.upload("/api/media/upload", form);
        toast("Upload complete — stored in Supabase.", "ok"); viewMedia();
      } catch (err) {
        $("#mediaAlert").innerHTML = '<div class="alert ' + (err.status === 503 ? "alert-warn" : "alert-error") + '">' +
          esc(errMsg(err)) + "</div>";
        busy(btn, false);
      }
    });
    $("#mediaGenForm").addEventListener("submit", async function (e) {
      e.preventDefault();
      var prompt = $("#genPrompt").value.trim();
      if (!prompt) { toast("Describe the image first.", "error"); $("#genPrompt").focus(); return; }
      var btn = $("#mediaGenBtn"); busy(btn, true, "Generating image…");
      try {
        await API.post("/api/media/generate-image", { prompt: prompt });
        toast("Image generated and stored in Supabase.", "ok"); viewMedia();
      } catch (err) {
        $("#mediaAlert").innerHTML = '<div class="alert ' + (err.status === 503 ? "alert-warn" : "alert-error") + '">' +
          esc(errMsg(err)) + "</div>";
        busy(btn, false);
      }
    });
    draw();
  }

  /* ---------- AI assistant ---------- */
  /* Examples match intents the Worker actually supports. */
  var ASSISTANT_EXAMPLES = [
    "Prepare 5 posts about AI character consistency",
    "Show me all posts waiting for approval",
    "Prepare a performance report",
    "Prepare a promotional campaign for AIVORA AI Creator Academy"
  ];
  async function viewAssistant() {
    appEl.innerHTML = pageHead("Assistant", "AI Assistant",
      "Give an instruction; the Assistant creates a task on your Worker. Promotions, pricing and sensitive output still need your approval.") +
      '<section class="card mb"><label for="instruction">Instruction</label>' +
      '<textarea id="instruction" rows="3" placeholder="e.g. Draft three educational posts about AI filmmaking for this week"></textarea>' +
      '<div class="row mt">' + ASSISTANT_EXAMPLES.map(function (x) {
        return '<button type="button" class="chip" data-example="' + esc(x) + '">' + esc(x) + "</button>";
      }).join("") + '</div><p class="mt"><button type="button" class="btn btn-coral" id="taskBtn">' + icon("assistant") + ' Run task</button></p>' +
      '<div id="taskAlert"></div></section><h2>Task history</h2><div id="taskList">' + loading("Loading tasks…") + "</div>";
    $all("[data-example]").forEach(function (b) {
      b.addEventListener("click", function () { $("#instruction").value = b.getAttribute("data-example"); $("#instruction").focus(); });
    });
    $("#taskBtn").addEventListener("click", async function () {
      var instruction = $("#instruction").value.trim();
      if (!instruction) { toast("Write an instruction first.", "error"); return; }
      var btn = this; busy(btn, true, "Creating task…"); $("#taskAlert").innerHTML = "";
      try {
        var taskRes = await API.post("/api/assistant/tasks", { instruction: instruction });
        var task = (taskRes && taskRes.task) || taskRes;
        toast("Task created.", "ok");
        $("#instruction").value = "";
        await loadTasks();
        if (task && task.id) showTask(task);
      } catch (e) {
        $("#taskAlert").innerHTML = e.error === "ai_not_configured" || e.status === 503
          ? '<div class="alert alert-warn"><strong>AI is not configured yet.</strong> ' + esc(errMsg(e)) + ' <a href="#/settings">Configure it in Settings</a>.</div>'
          : '<div class="alert alert-error">' + esc(errMsg(e)) + "</div>";
      } finally { busy(btn, false); }
    });
    async function loadTasks() {
      try {
        var res = await API.get("/api/assistant/tasks");
        var tasks = asArray(res.items || res.tasks || res);
        var tasksById = {}; tasks.forEach(function (t) { tasksById[t.id] = t; });
        $("#taskList").innerHTML = tasks.length ? '<div class="list">' + tasks.map(function (t) {
          return '<article class="card"><div class="row-between"><span class="item-title">' + esc(t.instruction || "Task") + "</span>" +
            statusBadge(t.status || "pending") + '</div><p class="small muted">' + esc(fmtDate(t.createdAt)) + "</p>" +
            (t.result ? '<p class="caption-preview clamp">' + esc(typeof t.result === "string" ? t.result : JSON.stringify(t.result)) + "</p>" : "") +
            (t.error ? '<div class="alert alert-error">' + esc(t.error) + "</div>" : "") +
            '<p class="mt"><button type="button" class="btn btn-ghost btn-sm" data-task="' + esc(t.id) + '">View result</button></p></article>';
        }).join("") + "</div>"
          : emptyState("assistant", "No tasks yet", "Run your first instruction above and its result will be kept here.");
        $all("[data-task]").forEach(function (b) {
          b.addEventListener("click", function () { showTask(tasksById[b.getAttribute("data-task")]); });
        });
      } catch (e) { $("#taskList").innerHTML = errorState(e, "assistant"); bindRetry($("#taskList")); }
    }
    function showTask(task) {
      /* No GET /api/assistant/tasks/:id route exists; the list/POST payload
         already carries instruction, status and resultText. */
      if (!task) { toast("Task details are unavailable — reload the history.", "error"); return; }
      var result = task.resultText || task.result;
      var created = task.data && asArray(task.data.items);
      openModal('<div class="row-between"><h2>Assistant task</h2>' + statusBadge(task.status || "pending") + "</div>" +
        '<p><strong>Instruction:</strong> ' + esc(task.instruction || "") + '</p><p class="small muted">' + esc(fmtDate(task.createdAt)) + "</p>" +
        (result ? '<h3 class="mt">Result</h3><pre class="result">' + esc(typeof result === "string" ? result : JSON.stringify(result, null, 2)) + "</pre>"
          : '<p class="muted mt">No result yet — the task may still be running. Check back in a moment.</p>') +
        (created && created.length ? '<p class="mt"><a class="btn btn-primary btn-sm" href="#/content" data-close-btn>Review created drafts</a></p>' : "") +
        '<div class="row mt"><button type="button" class="btn btn-ghost" data-close-btn>Close</button></div>');
      $all("[data-close-btn]", document.getElementById("modalRoot")).forEach(function (b) {
        b.addEventListener("click", closeModal);
      });
    }
    loadTasks();
  }

  /* ---------- analytics ---------- */
  async function viewAnalytics() {
    appEl.innerHTML = pageHead("Analytics", "Analytics",
      "Only real numbers returned by Meta through your Worker are shown. Anything Meta does not provide is labelled unavailable — never estimated.") +
      loading("Loading analytics…");
    try {
      var d = await API.get("/api/analytics/summary?days=" + state.analyticsDays + "&live=0");
      /* Worker shape: { days, platforms:{facebook:{totals,series}},
         unavailable:["facebook.reach",...], live, content:{published,scheduled,
         pendingApproval,failed}, generatedAt }. */
      var platforms = d.platforms || {};
      var unavailable = asArray(d.unavailable).map(String);
      var labels = [["followers", "Followers"], ["reach", "Reach"], ["impressions", "Impressions"],
        ["engagement", "Engagement"], ["likes", "Likes"], ["comments", "Comments"],
        ["shares", "Shares"], ["views", "Views"]];
      function platformCard(key, title) {
        var totals = (platforms[key] && platforms[key].totals) || {};
        var anyData = labels.some(function (pair) { return fmtNum(totals[pair[0]]) !== null; });
        return '<section class="card"><div class="row-between"><h2>' + esc(title) + "</h2>" +
          (anyData ? '<span class="pill pill-ok">Data available</span>' : '<span class="pill pill-warn">No data yet</span>') + "</div>" +
          (anyData ? '<div class="mini-stats">' + labels.map(function (pair) {
            var n = fmtNum(totals[pair[0]]);
            return '<div><p class="stat-label">' + esc(pair[1]) + '</p><p class="stat-num-sm">' +
              (n === null ? "—" : esc(n)) + "</p>" +
              (n === null ? '<p class="field-hint">Unavailable</p>' : "") + "</div>";
          }).join("") + "</div>"
          : '<p class="muted">No analytics snapshots for ' + esc(title) + " in this period. Connect the account " +
            "in Accounts, then sync — numbers are never estimated.</p>" +
            '<p class="mt"><a class="btn btn-ghost btn-sm" href="#/accounts">Manage accounts</a></p>') +
          "</section>";
      }
      var content = d.content || {};
      function contentStat(label, value, href) {
        var n = fmtNum(value);
        return '<a class="card" href="' + href + '" style="color:inherit"><p class="stat-label">' + esc(label) +
          '</p><p class="stat-num">' + (n === null ? "—" : esc(n)) + "</p></a>";
      }
      appEl.innerHTML = pageHead("Analytics", "Analytics",
        "Stored Meta snapshots for the last " + state.analyticsDays + " days. Anything Meta does not provide is labelled unavailable — never estimated.") +
        '<div class="tabs" role="tablist">' + [7, 30, 90].map(function (days) {
          return '<button type="button" class="tab' + (state.analyticsDays === days ? " active" : "") + '" data-days="' + days + '">Last ' + days + " days</button>";
        }).join("") + "</div>" +
        '<div class="mb">' + platformCard("facebook", "Facebook Page") + "</div>" +
        "<h2>Content</h2>" +
        '<div class="grid grid-4 mb">' +
          contentStat("Published", content.published, "#/content") +
          contentStat("Scheduled", content.scheduled, "#/calendar") +
          contentStat("Pending approval", content.pendingApproval, "#/approvals") +
          contentStat("Failed", content.failed, "#/content") +
        "</div>" +
        '<section class="card"><h2>Sync from Meta</h2>' +
        '<p class="muted small">Pull the latest available insights from your connected accounts into stored snapshots. ' +
        "Metrics Meta does not grant stay unavailable.</p>" +
        '<p class="mt"><button type="button" class="btn btn-primary" id="analyticsSyncBtn">' + icon("refresh") + ' Sync now</button></p>' +
        '<div id="analyticsSyncAlert"></div></section>' +
        (unavailable.length ? '<div class="alert alert-info">Unavailable from Meta for this period: ' +
          esc(unavailable.join(", ")) + ". These are shown as unavailable rather than guessed.</div>" : "") +
        (d.generatedAt ? '<p class="small muted">Generated ' + esc(fmtDate(d.generatedAt)) + ".</p>" : "");
      $all("[data-days]").forEach(function (b) {
        b.addEventListener("click", function () { state.analyticsDays = Number(b.getAttribute("data-days")); viewAnalytics(); });
      });
      $("#analyticsSyncBtn").addEventListener("click", async function () {
        var btn = this; busy(btn, true, "Syncing…");
        try {
          var r = await API.post("/api/analytics/sync", {});
          var synced = asArray(r.synced).length;
          $("#analyticsSyncAlert").innerHTML = '<div class="alert ' + (synced ? "alert-ok" : "alert-warn") + '">' +
            esc(r.message || ("Synced " + synced + " account(s).")) +
            (asArray(r.unavailable).length ? " Unavailable: " + esc(asArray(r.unavailable).join(", ")) + "." : "") + "</div>";
          if (synced) setTimeout(viewAnalytics, 900);
        } catch (e) {
          $("#analyticsSyncAlert").innerHTML = '<div class="alert alert-error">' + esc(errMsg(e)) + "</div>";
        } finally { busy(btn, false); }
      });
    } catch (e) { appEl.innerHTML = pageHead("Analytics", "Analytics", "") + errorState(e, "analytics"); bindRetry(appEl); }
  }

  /* ---------- comments ---------- */
  async function viewComments() {
    appEl.innerHTML = pageHead("Comments", "Comments",
      "Review comments, get a suggested reply, edit it, and only send when you approve.") + loading("Loading comments…");
    try {
      var res = await API.get("/api/comments");
      var comments = asArray(res.items || res.comments || res);
      var syncNote = res.syncError
        ? '<div class="alert alert-warn"><strong>Could not sync new comments from Meta:</strong> ' + esc(res.syncError) +
          " Showing previously stored comments.</div>" : "";
      appEl.innerHTML = pageHead("Comments", "Comments",
        "Review comments, get a suggested reply, edit it, and only send when you approve.") +
        syncNote +
        (comments.length ? '<div class="list">' + comments.map(function (c) {
          var suggested = ""; /* suggestions come from the suggest-reply endpoint, not the list */
          return '<article class="card" data-comment="' + esc(c.id) + '">' +
            '<div class="row-between"><span class="item-title">' + esc(c.author || c.authorName || c.name || "Commenter") + "</span>" +
            '<span class="row">' + (c.repliedAt ? '<span class="pill pill-ok">Replied</span>' : '<span class="pill pill-warn">Needs reply</span>') + "</span></div>" +
            '<p class="small muted">' + esc(platformLabel(c.platform)) +
            ((c.commentedAt || c.createdAt) ? " · " + esc(fmtDate(c.commentedAt || c.createdAt)) : "") + "</p>" +
            '<p class="caption-preview">' + esc(c.message || "") + "</p>" +
            (c.replyText ? '<p class="small muted">Your reply: ' + esc(c.replyText) + "</p>" : "") +
            '<label for="reply-' + esc(c.id) + '">Reply</label><textarea id="reply-' + esc(c.id) + '" rows="3" data-reply placeholder="Write a reply, or ask AI to suggest one.">' + esc(suggested) + "</textarea>" +
            '<div class="row mt"><button type="button" class="btn btn-ghost btn-sm" data-suggest="' + esc(c.id) + '">' + icon("sparkles") + ' Suggest reply</button>' +
            '<button type="button" class="btn btn-primary btn-sm" data-send="' + esc(c.id) + '">Approve &amp; send reply</button></div></article>';
        }).join("") + "</div>"
        : emptyState("comments", "No comments to review", "New Facebook Page comments will appear here for your review."));
      $all("[data-suggest]").forEach(function (btn) {
        btn.addEventListener("click", async function () {
          busy(btn, true, "Thinking…");
          try {
            var r = await API.post("/api/comments/" + encodeURIComponent(btn.getAttribute("data-suggest")) + "/suggest-reply", {});
            var text = r.suggestedReply || r.suggestion || r.reply || r.message || "";
            var card = btn.closest("[data-comment]");
            if (text && card) { $("[data-reply]", card).value = text; toast("Suggestion ready — edit it before sending.", "ok"); }
            else toast("No suggestion was returned.", "error");
          } catch (e) {
            toast(e.error === "ai_not_configured" || e.status === 503
              ? "AI is not configured yet — add your provider in Settings, or write the reply yourself."
              : errMsg(e), "error");
          } finally { busy(btn, false); }
        });
      });
      $all("[data-send]").forEach(function (btn) {
        btn.addEventListener("click", async function () {
          var card = btn.closest("[data-comment]");
          var message = card ? $("[data-reply]", card).value.trim() : "";
          if (!message) { toast("Write a reply first.", "error"); return; }
          if (!confirmAction("Send this reply publicly?")) return;
          busy(btn, true, "Sending…");
          try {
            await API.post("/api/comments/" + encodeURIComponent(btn.getAttribute("data-send")) + "/reply", { message: message });
            toast("Reply sent.", "ok"); viewComments();
          } catch (e) { toast(errMsg(e), "error"); busy(btn, false); }
        });
      });
    } catch (e) { appEl.innerHTML = pageHead("Comments", "Comments", "") + errorState(e, "comments"); bindRetry(appEl); }
  }

  /* ---------- notifications ---------- */
  async function viewNotifications() {
    appEl.innerHTML = pageHead("Notifications", "Notifications", "") + loading("Loading notifications…");
    try {
      var res = await API.get("/api/notifications");
      var items = asArray(res.items || res.notifications || res);
      var unread = typeof res.unreadCount === "number" ? res.unreadCount
        : items.filter(function (n) { return !n.read && !n.readAt; }).length;
      appEl.innerHTML = pageHead("Notifications", "Notifications",
        unread ? unread + " unread." : "You are all caught up.",
        items.length ? '<button type="button" class="btn btn-ghost btn-sm" id="readAllBtn">Mark all read</button>' : "") +
        (items.length ? '<div class="list">' + items.map(function (n) {
          var isUnread = !n.read && !n.readAt;
          return '<article class="card"><div class="row-between"><span class="item-title">' + esc(n.title || n.type || "Notification") + "</span>" +
            (isUnread ? '<span class="pill pill-coral">Unread</span>' : '<span class="pill">Read</span>') + "</div>" +
            (n.message || n.body ? '<p class="caption-preview">' + esc(n.message || n.body) + "</p>" : "") +
            '<p class="small muted">' + esc(fmtDate(n.createdAt)) + "</p>" +
            (isUnread ? '<p class="mt"><button type="button" class="btn btn-ghost btn-sm" data-read="' + esc(n.id) + '">Mark read</button></p>' : "") +
            "</article>";
        }).join("") + "</div>"
        : emptyState("bell", "No notifications", "Approvals needed, publishing results and account alerts will appear here."));
      var all = $("#readAllBtn");
      if (all) all.addEventListener("click", async function () {
        busy(all, true);
        try { await API.post("/api/notifications/read-all", {}); toast("All marked read.", "ok"); viewNotifications(); }
        catch (e) { toast(errMsg(e), "error"); busy(all, false); }
      });
      $all("[data-read]").forEach(function (btn) {
        btn.addEventListener("click", async function () {
          busy(btn, true);
          try { await API.post("/api/notifications/" + encodeURIComponent(btn.getAttribute("data-read")) + "/read", {}); viewNotifications(); }
          catch (e) { toast(errMsg(e), "error"); busy(btn, false); }
        });
      });
    } catch (e) { appEl.innerHTML = pageHead("Notifications", "Notifications", "") + errorState(e, "notifications"); bindRetry(appEl); }
  }

  /* ---------- accounts (Meta) ---------- */
  async function viewAccounts(params) {
    appEl.innerHTML = pageHead("Accounts", "Facebook Page",
      "Connect through official Meta OAuth. Autopilot only ever uses the Facebook Page you select.") + loading("Loading accounts…");
    var accounts = [], pendingPages = [], loadError = null;
    try {
      var res = await API.get("/api/meta/accounts");
      accounts = asArray(res.accounts || res).filter(function (a) { return /facebook|fb/i.test(a.platform || ""); });
      pendingPages = asArray(res.pendingPages);
    } catch (e) { loadError = e; }
    var oauthNote = "";
    if (params && params.get("connected") === "1") {
      oauthNote = '<div class="alert alert-ok">Meta connected. Select your Page below to finish setup.</div>';
    } else if (params && params.get("connected") === "0") {
      oauthNote = '<div class="alert alert-error">Meta connection did not complete' +
        (params.get("error") ? " (" + esc(params.get("error")) + ")" : "") + ". Please try connecting again.</div>";
    }
    function accountCard(a) {
      var expires = a.tokenExpiresAt || a.expiresAt;
      var expired = expires && new Date(expires) < new Date();
      return '<article class="card"><div class="row-between"><h2>' + esc(platformLabel([a.platform])) + "</h2>" +
        (a.connected ? '<span class="pill pill-ok">Connected</span>' : '<span class="pill pill-warn">Not connected</span>') + "</div>" +
        (a.name ? '<p><strong>' + esc(a.name) + "</strong></p>" : "") +
        (a.username ? '<p class="small muted">@' + esc(a.username) + "</p>" : "") +
        (a.pageId ? '<p class="small muted">Page ID: ' + esc(a.pageId) + "</p>" : "") +
        (expires ? '<p class="small ' + (expired ? "" : "muted") + '">Access ' +
          (expired ? "<strong>expired</strong> " : "expires ") + esc(fmtDate(expires)) + "</p>" : "") +
        (a.connected ? '<p class="mt"><button type="button" class="btn btn-danger btn-sm" data-disconnect="' + esc(a.platform) + '">Disconnect ' +
          esc(platformLabel([a.platform])) + "</button></p>" : "") + "</article>";
    }
    var pendingCard = pendingPages.length
      ? '<section class="card mb"><h2>Select your Facebook Page</h2>' +
        '<p class="muted small">Meta returned these Pages. Autopilot will use only the one you select.</p>' +
        '<div class="list">' + pendingPages.map(function (pg) {
          var pid = pg.pageId || pg.accountId || pg.id;
          return '<div class="switch-row"><div><strong>' + esc(pg.name || pid) + "</strong>" +
            '<p class="small muted">Page ID: ' + esc(pid) + "</p></div>" +
            '<button type="button" class="btn btn-primary btn-sm" data-select-page="' + esc(pid) + '">Select</button></div>';
        }).join("") + "</div></section>"
      : "";
    appEl.innerHTML = pageHead("Accounts", "Facebook Page",
      "Connect through official Meta OAuth. Autopilot only ever uses the Facebook Page you select.") +
      '<section class="card mb"><h2>Connect with Meta</h2>' +
      '<p class="muted">You will be redirected to Meta to approve access for your Facebook Page. ' +
      "Meta app review may be required before publishing permissions work in production — if Meta refuses a permission, that is shown honestly, never worked around.</p>" +
      '<p class="mt"><button type="button" class="btn btn-primary" id="metaConnectBtn">Connect Facebook Page</button></p>' +
      '<div id="metaAlert">' + oauthNote + '</div></section>' + pendingCard +
      (loadError ? errorState(loadError, "accounts")
        : accounts.length ? '<div class="grid grid-2 mb">' + accounts.map(accountCard).join("") + "</div>"
        : emptyState("accounts", "No Page connected yet", "Use the Meta connect button above to link your Facebook Page.")) +
      '<section class="card"><h2>Select a Page by ID</h2>' +
      '<p class="muted small">If Meta returned several Pages and they are not listed above, paste the Page ID to select it.</p>' +
      '<form id="selectPageForm"><label for="pageId">Page ID</label><input id="pageId" required placeholder="e.g. 123456789012345">' +
      '<p class="mt"><button type="submit" class="btn btn-ghost" id="selectPageBtn">Select this Page</button></p></form></section>';
    bindRetry(appEl);
    $("#metaConnectBtn").addEventListener("click", async function () {
      var btn = this; busy(btn, true, "Opening Meta…");
      try {
        var r = await API.get("/api/meta/oauth/start");
        var url = safeUrl(r.url);
        if (!url) throw { message: "The Worker did not return a Meta OAuth URL. Check the Meta app settings on the Worker." };
        window.location.href = url;
      } catch (e) {
        $("#metaAlert").innerHTML = '<div class="alert alert-error">' + esc(errMsg(e)) + "</div>";
        busy(btn, false);
      }
    });
    function bindSelect(root) {
      $all("[data-select-page]", root).forEach(function (btn) {
        btn.addEventListener("click", async function () {
          busy(btn, true, "Selecting…");
          try {
            await API.post("/api/meta/accounts/select", { pageId: btn.getAttribute("data-select-page") });
            toast("Page selected.", "ok"); viewAccounts();
          } catch (e) { toast(errMsg(e), "error"); busy(btn, false); }
        });
      });
    }
    bindSelect(appEl);
    $all("[data-disconnect]").forEach(function (btn) {
      btn.addEventListener("click", async function () {
        var platform = btn.getAttribute("data-disconnect");
        if (!confirmAction("Disconnect " + platformLabel([platform]) + "? Autopilot will no longer publish there.")) return;
        busy(btn, true);
        try { await API.post("/api/meta/disconnect", { platform: platform }); toast("Disconnected.", "ok"); viewAccounts(); }
        catch (e) { toast(errMsg(e), "error"); busy(btn, false); }
      });
    });
    $("#selectPageForm").addEventListener("submit", async function (e) {
      e.preventDefault();
      var btn = $("#selectPageBtn"); busy(btn, true, "Selecting…");
      try {
        await API.post("/api/meta/accounts/select", { pageId: $("#pageId").value.trim() });
        toast("Page selected.", "ok"); viewAccounts();
      } catch (err) { toast(errMsg(err), "error"); busy(btn, false); }
    });
  }

  /* ---------- settings ---------- */
  async function viewSettings() {
    appEl.innerHTML = pageHead("Settings", "Settings", "") + loading("Loading settings…");
    var s = null, loadError = null;
    try { s = await API.get("/api/settings"); state.settings = s; if (s.timezone) state.timezone = s.timezone; }
    catch (e) { loadError = e; s = {}; }
    var ai = s.ai || {};
    var categories = asArray(s.categories);
    var tzOptions = TIMEZONES.indexOf(state.timezone) === -1 ? [state.timezone].concat(TIMEZONES) : TIMEZONES;
    appEl.innerHTML = pageHead("Settings", "Settings",
      "Secrets (AI key, Meta tokens) live only on your Worker — they are never shown back here.") +
      (loadError ? '<div class="alert alert-error">Settings could not be loaded: ' + esc(errMsg(loadError)) +
        " The API URL section below still works so you can fix the connection.</div>" : "") +
      '<div class="grid grid-2">' +
      '<section class="card"><h2>Autopilot</h2>' +
        '<div class="switch-row"><div><strong>Autopilot enabled</strong><p class="small muted">Routine educational posts may publish automatically, per the category rules.</p></div>' +
        '<label class="switch"><input type="checkbox" id="autopilotEnabled"' + (s.autopilotEnabled ? " checked" : "") + ' aria-label="Autopilot enabled"><span></span></label></div>' +
        '<div class="switch-row"><div><strong>Emergency pause</strong><p class="small muted">Stops all automatic publishing and planning immediately. Scheduled posts are kept, not deleted.</p></div>' +
        '<label class="switch"><input type="checkbox" id="autopilotPaused"' + (s.autopilotPaused ? " checked" : "") + ' aria-label="Autopilot paused"><span></span></label></div>' +
        '<label for="brandVoice">Brand voice</label>' +
        '<textarea id="brandVoice" rows="3" placeholder="e.g. Warm, practical, simple English for beginner AI creators.">' + esc(s.brandVoice || "") + "</textarea>" +
        '<p class="field-hint">Guides AI-generated captions. Stored on your Worker.</p>' +
        '<label for="timezone">Timezone</label><select id="timezone">' +
          tzOptions.map(function (tz) { return '<option' + (tz === state.timezone ? " selected" : "") + ">" + esc(tz) + "</option>"; }).join("") + "</select>" +
        '<p class="field-hint">Scheduling and dashboard dates use this timezone. Default: Africa/Lagos.</p>' +
        '<p class="mt"><button type="button" class="btn btn-primary" id="saveGeneralBtn">Save autopilot settings</button></p></section>' +
      '<section class="card"><h2>Autonomous AI strategist</h2>' +
        '<div class="switch-row"><div><strong>Autonomous planning</strong><p class="small muted">The AI studies your knowledge profile and recent posts, plans three connected Facebook posts a day, and schedules routine ones automatically. Promotions still need your approval. Needs Groq configured and a knowledge profile (AI Strategy).</p></div>' +
        '<label class="switch"><input type="checkbox" id="autonomousEnabled"' + (s.autonomousEnabled ? " checked" : "") + ' aria-label="Autonomous planning"><span></span></label></div>' +
        '<div class="grid grid-3">' +
        '<div><label for="timeMorning">Morning post</label><input id="timeMorning" type="time" value="' + esc((s.postingTimes && s.postingTimes.morning) || "08:00") + '"></div>' +
        '<div><label for="timeAfternoon">Afternoon post</label><input id="timeAfternoon" type="time" value="' + esc((s.postingTimes && s.postingTimes.afternoon) || "13:00") + '"></div>' +
        '<div><label for="timeNight">Night post</label><input id="timeNight" type="time" value="' + esc((s.postingTimes && s.postingTimes.night) || "19:00") + '"></div></div>' +
        '<p class="field-hint">Times are ' + esc(state.timezone) + '. Morning introduces a topic, afternoon shows how to apply it, night gives an example or discussion.</p>' +
        '<p class="mt"><a class="btn btn-coral btn-sm" href="#/strategy">' + icon("sparkles") + ' Open AI Strategy</a></p></section>' +
      '<section class="card"><h2>AI text generation (Groq)</h2>' +
        '<p>' + (ai.configured ? '<span class="pill pill-ok">Configured</span>' : '<span class="pill pill-warn">Not configured</span>') +
        ' <span class="muted small">Groq · ' + esc(ai.model || "") + '</span></p>' +
        '<p class="small muted">All captions, strategy and planning use Groq. The API key lives only as the ' +
        '<strong>GROQ_API_KEY</strong> secret in Cloudflare (Workers &amp; Pages → aivora-autopilot → Settings → ' +
        'Variables and Secrets) — it is never entered or shown here. Model is set by the GROQ_MODEL Worker variable.</p>' +
        '<p><button type="button" class="btn btn-ghost" id="aiTestBtn">Test Groq connection</button></p>' +
        '<div id="aiAlert"></div>' +
        '<h3>Image generation (separate, optional)</h3>' +
        '<p class="field-hint">' + (ai.imageConfigured ? "Image generation is configured." :
          "Groq does not generate images. To auto-generate branded images, configure a separate image provider below. Autopilot generates images only — never videos.") + '</p>' +
        '<form id="aiForm"><label for="aiBaseUrl">Image provider base URL</label><input id="aiBaseUrl" type="url" placeholder="https://api.example.com/v1" value="' + esc(ai.imageBaseUrl || "") + '">' +
        '<label for="aiImageModel">Image model</label><input id="aiImageModel" placeholder="e.g. your provider image model" value="' + esc(ai.imageModel || "") + '">' +
        '<label for="aiApiKey">Image provider API key (write-only)</label><input id="aiApiKey" type="password" autocomplete="off" placeholder="Paste image provider key (leave blank to keep current)">' +
        '<div class="row mt"><button type="submit" class="btn btn-primary" id="aiSaveBtn">Save image provider</button></div></form></section>' +
      '<section class="card"><h2>Media storage (Supabase)</h2>' +
        '<p>' + (s.mediaStorage && s.mediaStorage.configured
          ? '<span class="pill pill-ok">Configured</span>'
          : '<span class="pill pill-warn">Not configured</span>') +
        ' <span class="muted small">Bucket: ' + esc((s.mediaStorage && s.mediaStorage.bucket) || "aivora-media") +
        ((s.mediaStorage && s.mediaStorage.bucketPublic) ? " (public)" : " (private, signed URLs)") + "</span></p>" +
        '<p class="small muted">Generated images and your uploaded images/videos are stored in Supabase Storage. ' +
        "The service-role key lives only as a Cloudflare Worker secret — it is never shown here or sent to this browser. " +
        "See docs/SUPABASE_SETUP.md in the repository to connect it.</p></section>" +
      '<section class="card"><h2>Category rules</h2>' +
        '<p class="muted small">“Auto” categories may publish without approval. “Approval” categories always wait for you. ' +
        "Promotions, pricing and sensitive content should stay on Approval — the Worker enforces this even if a category is set to Auto.</p>" +
        (categories.length ? categories.map(function (c) {
          var mode = String(c.mode || "APPROVAL").toUpperCase();
          return '<div class="switch-row"><div><strong>' + esc(c.name || c.id) + '</strong>' +
            (c.description ? '<p class="small muted">' + esc(c.description) + "</p>" : "") + "</div>" +
            '<span class="pill ' + (mode === "AUTO" ? "pill-teal" : "pill-warn") + '">' +
            (mode === "AUTO" ? "Auto" : "Approval") + "</span></div>";
        }).join("") +
        '<p class="field-hint">These rules are set in your Worker database. Editing them from the dashboard ' +
        "is not supported by the Worker yet, so they are shown read-only rather than pretending to save.</p>"
        : '<p class="muted">No categories were returned by the API.</p>') + "</section>" +
      '<section class="card"><h2>Worker API URL</h2>' + apiUrlField() +
        '<div class="row mt"><button type="button" class="btn btn-primary" id="saveApiUrlBtn">Save API URL</button>' +
        '<button type="button" class="btn btn-ghost" id="testApiBtn">Test connection</button>' +
        '<button type="button" class="btn btn-ghost" id="clearApiUrlBtn">Reset to config.js</button></div>' +
        '<div id="apiAlert"></div></section>' +
      '<section class="card"><h2>Change password</h2><form id="passwordForm">' +
        '<label for="currentPassword">Current password</label><input id="currentPassword" type="password" autocomplete="current-password" required>' +
        '<label for="newPassword">New password</label><input id="newPassword" type="password" autocomplete="new-password" minlength="8" required>' +
        '<p class="mt"><button type="submit" class="btn btn-coral" id="passwordBtn">Change password</button></p></form></section>' +
      '<section class="card"><h2>About / how Autopilot decides</h2>' +
        '<p class="small">AIVORA AUTOPILOT is your private owner dashboard. Routine educational posts may auto-publish; promotions, pricing and sensitive content always need your approval. That hybrid rule is enforced by the Worker and is never bypassed. Statistics come only from your database and official Meta responses — unavailable numbers are labelled, never invented.</p><p class="small"><a href="privacy-policy/" target="_blank" rel="noopener">Privacy Policy</a></p></section>' +
      '<section class="card"><h2>Session</h2><p class="muted">Logged in as <strong>' + esc(API.username() || "owner") + "</strong>.</p>" +
        '<p class="mt"><button type="button" class="btn btn-ghost" id="logoutBtnSettings">Log out</button></p></section>' +
      "</div>";

    $("#saveGeneralBtn").addEventListener("click", async function () {
      var btn = this; busy(btn, true, "Saving…");
      try {
        var updated = await API.put("/api/settings", {
          timezone: $("#timezone").value,
          brandVoice: $("#brandVoice").value,
          autopilotEnabled: $("#autopilotEnabled").checked,
          autonomousEnabled: $("#autonomousEnabled").checked,
          postingTimes: {
            morning: $("#timeMorning").value || "08:00",
            afternoon: $("#timeAfternoon").value || "13:00",
            night: $("#timeNight").value || "19:00"
          }
        });
        /* PUT /api/settings ignores autopilotPaused; pause/resume has its
           own endpoints, so call the right one when the switch differs. */
        if ($("#autopilotPaused").checked !== !!s.autopilotPaused) {
          await API.post($("#autopilotPaused").checked ? "/api/autopilot/pause" : "/api/autopilot/resume", {});
          s.autopilotPaused = $("#autopilotPaused").checked;
        }
        if (updated && updated.timezone) state.timezone = updated.timezone;
        else state.timezone = $("#timezone").value;
        updateAutopilotPill({ enabled: $("#autopilotEnabled").checked, paused: $("#autopilotPaused").checked });
        toast("Settings saved.", "ok");
      } catch (e) { toast(errMsg(e), "error"); }
      finally { busy(btn, false); }
    });
    $("#aiForm").addEventListener("submit", async function (e) {
      e.preventDefault();
      var btn = $("#aiSaveBtn"); busy(btn, true, "Saving…");
      var body = { baseUrl: $("#aiBaseUrl").value.trim(), imageModel: $("#aiImageModel").value.trim() };
      var key = $("#aiApiKey").value;
      if (key) body.apiKey = key;
      try {
        await API.post("/api/settings/ai", body);
        $("#aiApiKey").value = "";
        toast("Image provider saved.", "ok"); viewSettings();
      } catch (err) { $("#aiAlert").innerHTML = '<div class="alert alert-error">' + esc(errMsg(err)) + "</div>"; busy(btn, false); }
    });
    $("#aiTestBtn").addEventListener("click", async function () {
      var btn = this; busy(btn, true, "Testing…");
      try {
        var r = await API.post("/api/settings/ai/test", {});
        $("#aiAlert").innerHTML = '<div class="alert alert-ok">Groq connection works' +
          (r.provider ? " (" + esc(r.provider) + (r.model ? " · " + esc(r.model) : "") + ")" : "") + ".</div>";
      } catch (e) {
        $("#aiAlert").innerHTML = '<div class="alert ' + (e.error === "ai_not_configured" || e.status === 503 ? "alert-warn" : "alert-error") + '">' +
          esc(errMsg(e)) + "</div>";
      } finally { busy(btn, false); }
    });
    $("#saveApiUrlBtn").addEventListener("click", function () {
      saveApiUrlFromField();
      $("#apiAlert").innerHTML = '<div class="alert alert-ok">API URL saved in this browser: ' + esc(API.getBase()) + "</div>";
      toast("API URL saved.", "ok");
    });
    $("#clearApiUrlBtn").addEventListener("click", function () {
      API.setBase("");
      $("#apiUrl").value = API.getBase();
      $("#apiAlert").innerHTML = '<div class="alert alert-info">Reset to the config.js URL: ' + esc(API.getBase()) + "</div>";
    });
    $("#testApiBtn").addEventListener("click", async function () {
      saveApiUrlFromField();
      var btn = this; busy(btn, true, "Testing…");
      try {
        var health = await API.get("/api/health");
        $("#apiAlert").innerHTML = '<div class="alert alert-ok">Worker reachable' +
          (health && health.status ? " — status: " + esc(health.status) : "") + ".</div>";
      } catch (e) { $("#apiAlert").innerHTML = '<div class="alert alert-error">' + esc(errMsg(e)) + "</div>"; }
      finally { busy(btn, false); }
    });
    $("#passwordForm").addEventListener("submit", async function (e) {
      e.preventDefault();
      var btn = $("#passwordBtn"); busy(btn, true, "Changing…");
      try {
        await API.post("/api/auth/change-password", {
          currentPassword: $("#currentPassword").value, newPassword: $("#newPassword").value
        });
        $("#currentPassword").value = ""; $("#newPassword").value = "";
        toast("Password changed.", "ok");
      } catch (err) { toast(errMsg(err), "error"); }
      finally { busy(btn, false); }
    });
    $("#logoutBtnSettings").addEventListener("click", doLogout);
  }

  /* ---------- AI strategy ---------- */
  async function viewStrategy() {
    appEl.innerHTML = pageHead("AI Strategy", "Autonomous content strategist",
      "Teach the AI what you are building. It studies your recent Facebook posts, plans three connected posts a day, and schedules routine ones automatically — promotions always wait for your approval.") +
      loading("Loading strategy…");
    var d;
    try { d = await API.get("/api/strategy/plan"); }
    catch (e) { appEl.innerHTML = pageHead("AI Strategy", "Autonomous content strategist", "") + errorState(e, "strategy"); bindRetry(appEl); return; }
    var k = d.knowledge || {};
    var settings = d.settings || {};
    var times = settings.postingTimes || {};
    var plan = asArray(d.plan);
    var recent = asArray(d.recentPublished);
    var opportunities = asArray(d.opportunities);
    function field(id, label, value, rows, hint) {
      return '<label for="' + id + '">' + label + '</label><textarea id="' + id + '" rows="' + rows + '">' +
        esc(value || "") + "</textarea>" + (hint ? '<p class="field-hint">' + hint + "</p>" : "");
    }
    function slotCard(slot) {
      var status = slot.contentStatus || slot.status;
      return '<article class="card list-item"><div class="item-main">' +
        '<div class="row-between"><span class="item-title">' + esc(slot.topic || slot.contentTitle || "Planned post") +
        "</span>" + statusBadge(status) + "</div>" +
        '<p class="small muted">' + esc(slot.planDate) + " · " + esc(slot.slot) + " · " +
        esc(fmtDate(slot.scheduledAt)) + (slot.contentType ? " · " + esc(slot.contentType) : "") +
        (slot.seriesKey ? " · series: " + esc(slot.seriesKey) : "") +
        (formatLabel(slot) ? " · " + esc(formatLabel(slot)) : "") +
        (slot.qualityScore != null ? " · quality " + esc(slot.qualityScore) + "/100" : "") + "</p>" +
        (slot.rationale ? '<p class="small"><strong>Why:</strong> ' + esc(slot.rationale) + "</p>" : "") +
        (slot.contentItemId ? '<p class="mt"><a class="btn btn-ghost btn-sm" href="#/create?id=' +
          encodeURIComponent(slot.contentItemId) + '">Review / edit post</a></p>' : "") +
        "</div></article>";
    }
    appEl.innerHTML = pageHead("AI Strategy", "Autonomous content strategist",
      "Three connected Facebook posts a day: morning introduces, afternoon applies, night gives an example or discussion.") +
      '<div id="strategyAlert"></div>' +
      '<div class="grid grid-2 mb">' +
      '<section class="card"><h2>What the AI understands</h2>' +
        (k.configured
          ? '<p>' + esc(k.businessDescription) + "</p>" +
            (k.goals ? '<p class="small"><strong>Goals:</strong> ' + esc(k.goals) + "</p>" : "") +
            (k.targetAudience ? '<p class="small"><strong>Audience:</strong> ' + esc(k.targetAudience) + "</p>" : "") +
            (k.projects ? '<p class="small"><strong>Projects:</strong> ' + esc(k.projects) + "</p>" : "")
          : '<p class="muted">No knowledge profile yet. Fill in the form below so the AI plans around what you are actually building — it will not invent a business for you.</p>') +
        '<p class="small muted">Autonomous planning: <strong>' + (settings.autonomousEnabled ? "On" : "Off") +
        "</strong> · Daily times (" + esc(settings.timezone || state.timezone) + "): " +
        esc(times.morning || "08:00") + " / " + esc(times.afternoon || "13:00") + " / " + esc(times.night || "19:00") +
        ' · <a href="#/settings">Change in Settings</a></p>' +
        '<p>' + (d.aiConfigured ? '<span class="pill pill-ok">AI provider configured</span>'
          : '<span class="pill pill-warn">AI provider not configured</span>') + " " +
        (d.imageConfigured ? '<span class="pill pill-teal">Image generation ready</span>'
          : '<span class="pill pill-warn">Images: text-only until an image model is set</span>') + "</p>" +
        (d.aiConfigured ? "" : '<p class="small muted">Add the GROQ_API_KEY secret in Cloudflare before generating a plan (see Settings). Nothing is fabricated without it.</p>') +
      "</section>" +
      '<section class="card"><h2>Opportunities spotted</h2>' +
        (opportunities.length
          ? '<ul class="preview-list">' + opportunities.map(function (o) { return "<li>" + esc(o) + "</li>"; }).join("") + "</ul>"
          : '<p class="muted">No gaps detected from your recent history yet.</p>') +
        "<h2>Recently published</h2>" +
        (recent.length
          ? '<ul class="preview-list">' + recent.slice(0, 6).map(function (r) {
              return "<li>" + esc(r.topic || r.title || "Untitled") +
                ' <span class="muted small">· ' + esc(r.category || "") + " · " + esc(fmtDate(r.publishedAt)) + "</span></li>";
            }).join("") + "</ul>"
          : '<p class="muted">Nothing published yet — the first plan will start from your knowledge profile.</p>') +
      "</section></div>" +
      '<section class="card mb"><h2>Knowledge profile</h2>' +
        '<p class="muted small">This is the foundation for every planned post. Paste documents or notes into Materials. Only you can edit it.</p>' +
        field("kDescription", "Business description", k.businessDescription, 4, "What AIVORA is and what you are building.") +
        field("kGoals", "Goals", k.goals, 3, "") +
        field("kProjects", "Projects", k.projects, 3, "e.g. Aivora Tales, AIVORA AI Creator Academy, Autopilot.") +
        field("kProducts", "Products & services", k.productsServices, 3, "Promotions for these still need your approval before publishing.") +
        field("kAudience", "Target audience", k.targetAudience, 3, "") +
        field("kLinks", "Website / important links", k.links, 2, "") +
        field("kMaterials", "Materials (paste documents, notes, offers, FAQs)", k.materialsText, 6, "") +
        field("kVoice", "Brand voice notes", k.brandVoiceNotes, 3, "") +
        '<p class="mt"><button type="button" class="btn btn-primary" id="saveKnowledgeBtn">Save knowledge profile</button></p></section>' +
      '<section class="card mb"><h2>Generate plan</h2>' +
        '<p class="muted small">Plans missing morning/afternoon/night slots only — existing slots are never duplicated. ' +
        "Routine posts are scheduled automatically; promotional or sensitive ones go to Approvals. " +
        "Video slots are marked VIDEO REQUIRED for your upload; images are generated only when an image model is configured.</p>" +
        '<div class="row"><label for="planDays">Days</label><select id="planDays">' +
        [1, 2, 3, 5, 7].map(function (n) { return '<option value="' + n + '"' + (n === 3 ? " selected" : "") + ">" + n + "</option>"; }).join("") +
        '</select><button type="button" class="btn btn-coral" id="generatePlanBtn">' + icon("sparkles") + " Generate plan</button></div>" +
        '<div id="planResult"></div></section>' +
      "<h2>Upcoming plan</h2>" +
      (plan.length ? '<div class="list">' + plan.map(slotCard).join("") + "</div>"
        : emptyState("calendar", "No plan yet", "Save your knowledge profile, then generate a plan. With autonomous planning on, the Worker also tops up today and tomorrow automatically.")) +
      "";
    $("#saveKnowledgeBtn").addEventListener("click", async function () {
      var btn = this; busy(btn, true, "Saving…");
      try {
        await API.put("/api/strategy/knowledge", {
          businessDescription: $("#kDescription").value,
          goals: $("#kGoals").value,
          projects: $("#kProjects").value,
          productsServices: $("#kProducts").value,
          targetAudience: $("#kAudience").value,
          links: $("#kLinks").value,
          materialsText: $("#kMaterials").value,
          brandVoiceNotes: $("#kVoice").value
        });
        toast("Knowledge profile saved.", "ok"); viewStrategy();
      } catch (e) { toast(errMsg(e), "error"); busy(btn, false); }
    });
    $("#generatePlanBtn").addEventListener("click", async function () {
      var btn = this; busy(btn, true, "Planning…");
      try {
        var r = await API.post("/api/strategy/plan/generate", { days: Number($("#planDays").value) });
        var created = asArray(r.created), attention = asArray(r.needsAttention);
        $("#planResult").innerHTML = '<div class="alert alert-ok">Planned ' + created.length + " post(s)" +
          (attention.length ? "; " + attention.length + " slot(s) need your attention (see notifications)" : "") + "." +
          (r.summary ? "<br>" + esc(r.summary) : "") + "</div>";
        toast("Plan generated.", "ok");
        setTimeout(viewStrategy, 1200);
      } catch (e) {
        $("#planResult").innerHTML = '<div class="alert ' + (e.status === 503 || e.status === 409 ? "alert-warn" : "alert-error") + '">' +
          esc(errMsg(e)) + "</div>";
        busy(btn, false);
      }
    });
  }

  /* ---------- more (mobile) ---------- */
  function viewMore() {
    var tiles = [
      ["#/content", "content", "Content", "All drafts & posts"],
      ["#/media", "media", "Media", "Images & videos"],
      ["#/assistant", "assistant", "Assistant", "AI tasks"],
      ["#/analytics", "chart", "Analytics", "Real Meta numbers"],
      ["#/comments", "comments", "Comments", "Review & reply"],
      ["#/notifications", "bell", "Notifications", "Alerts & results"],
      ["#/strategy", "sparkles", "AI Strategy", "Autonomous planning"],
      ["#/accounts", "accounts", "Accounts", "Facebook Page"],
      ["#/settings", "settings", "Settings", "AI, rules & API URL"]
    ];
    appEl.innerHTML = pageHead("More", "Everything else", "") +
      '<div class="more-grid">' + tiles.map(function (t) {
        return '<a class="card more-tile" href="' + t[0] + '"><span class="nav-ico">' + icon(t[1]) + "</span>" + esc(t[2]) +
          "<small>" + esc(t[3]) + "</small></a>";
      }).join("") + '</div><p class="mt"><button type="button" class="btn btn-ghost btn-block" id="logoutBtnMore">Log out</button></p>';
    $("#logoutBtnMore").addEventListener("click", doLogout);
  }

  /* ---------- router ---------- */
  var ROUTES = {
    dashboard: viewDashboard, create: viewCreate, calendar: viewCalendar,
    approvals: viewApprovals, content: viewContent, media: viewMedia,
    assistant: viewAssistant, analytics: viewAnalytics, comments: viewComments,
    notifications: viewNotifications, accounts: viewAccounts, strategy: viewStrategy,
    settings: viewSettings, more: viewMore
  };
  function parseHash() {
    var raw = (location.hash || "#/dashboard").replace(/^#\/?/, "");
    var parts = raw.split("?");
    return { route: parts[0] || "dashboard", params: new URLSearchParams(parts[1] || "") };
  }
  function setActiveNav(route) {
    var mobileRoute = ["content", "media", "assistant", "analytics", "comments", "notifications", "accounts", "settings", "strategy"].indexOf(route) !== -1 ? "more" : route;
    $all("#sideNav a").forEach(function (a) { a.classList.toggle("active", a.getAttribute("data-route") === route); });
    $all(".bottom-nav a").forEach(function (a) { a.classList.toggle("active", a.getAttribute("data-route") === mobileRoute); });
  }
  var authChecked = false;
  async function render() {
    closeModal();
    var parsed = parseHash();
    if (parsed.route === "login" || parsed.route === "setup") {
      if (API.session() && authChecked) { location.hash = "#/dashboard"; return; }
      await checkAuth(parsed.route);
      return;
    }
    if (!authChecked) {
      var ok = await checkAuth(parsed.route);
      if (!ok) return;
    }
    if (!API.session()) { await checkAuth("login"); return; }
    authEl.hidden = true; shellEl.hidden = false;
    document.getElementById("sideUser").textContent = API.username() ? "Logged in as " + API.username() : "";
    var view = ROUTES[parsed.route] || viewDashboard;
    setActiveNav(ROUTES[parsed.route] ? parsed.route : "dashboard");
    window.scrollTo(0, 0);
    if (API.isPlaceholder() && parsed.route !== "settings") {
      setAutopilotPill("not-connected");
      appEl.innerHTML = pageHead("AIVORA AUTOPILOT", "Not connected yet", "") + notConnectedState();
      return;
    }
    try {
      var result = view(parsed.params);
      if (result && typeof result.catch === "function") {
        result.catch(function (e) {
          pillForError(e);
          appEl.innerHTML = pageHead("AIVORA AUTOPILOT", "Something went wrong", "") + errorState(e, parsed.route);
          bindRetry(appEl);
        });
      }
    } catch (e) {
      pillForError(e);
      appEl.innerHTML = pageHead("AIVORA AUTOPILOT", "Something went wrong", "") + errorState(e, parsed.route);
      bindRetry(appEl);
    }
  }
  async function checkAuth(wantedRoute) {
    try {
      var status = await API.get("/api/auth/status");
      authChecked = true;
      if (status.setupRequired) { viewSetup(); return false; }
      if (!status.authenticated && !API.session()) { viewLogin(); return false; }
      if (status.authenticated || API.session()) {
        if (wantedRoute === "login" || wantedRoute === "setup") { location.hash = "#/dashboard"; }
        // Learn timezone once for date formatting; failure is non-fatal.
        if (!state.settings) {
          try {
            state.settings = await API.get("/api/settings");
            if (state.settings.timezone) state.timezone = state.settings.timezone;
            updateAutopilotPill({ enabled: state.settings.autopilotEnabled, paused: state.settings.autopilotPaused });
          } catch (e) { pillForError(e); /* dashboard/settings will surface errors */ }
        }
        return true;
      }
      viewLogin(); return false;
    } catch (e) {
      pillForError(e);
      if (API.session() && wantedRoute !== "login" && wantedRoute !== "setup") {
        // Already signed in on this device but the Worker is unreachable:
        // show the shell with a clear not-connected/error state instead of
        // bouncing to login or leaving a blank dashboard.
        authChecked = true;
        return true;
      }
      authChecked = false;
      var notice = API.isPlaceholder()
        ? "The Worker API URL is still the placeholder. Paste your deployed Worker URL below, then log in or set up."
        : "Could not reach the Worker API (" + errMsg(e) + "). Check the API URL below.";
      if (wantedRoute === "setup") viewSetup(notice); else viewLogin(notice);
      return false;
    }
  }
  window.addEventListener("hashchange", render);
  window.addEventListener("aivora:unauthorized", function () {
    authChecked = false;
    viewLogin("Your session has expired. Please log in again.");
  });
  document.getElementById("logoutBtnSide").addEventListener("click", doLogout);
  setAutopilotPill("not-connected"); // until settings/dashboard confirm a state
  render();
})();
