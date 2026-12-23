/* FS-BATCH2-CLEAN-2026-12-03: reviewed and cleaned 2026-12-03 — renderLinks skips non-http(s) links; onRemoteFileShared accepts only /api/files/ URLs (defence in depth). */
/* Future Shield Meeting — Workspace (FS-BATCH2 Phase 1)
 * ============================================================
 * Persistent project Workspace + in-meeting file sharing + the
 * Projects section on the lobby. Vanilla JS, no framework.
 *
 * What it does:
 *  - Projects list (lobby): create / open / delete (confirm) / search /
 *    "start meeting" per project. Projects NEVER auto-delete; they stay
 *    in the History list until the user deletes one by hand.
 *  - Project detail: Files / Tasks / Notes / Links tabs.
 *  - Files: upload to POST /api/files (server-validated), preview for
 *    images/PDFs, download, delete. Files shared inside a meeting are
 *    saved under that meeting's project automatically; a meeting with no
 *    project saves into the built-in "ملفات الاجتماعات" project.
 *  - In-meeting: attach button in chat + Shared Files panel in the aside.
 *    "file-shared" / "file-deleted" travel over the room channel
 *    (app.js roomSend + server relay), so everyone refreshes live.
 *
 * Persistence (honest, as told to Hasan):
 *  - Project metadata (names/tasks/notes/links + file METADATA) mirrors
 *    to localStorage 'tfs-workspace-v1' (instant reload on this device)
 *    AND to the server (GET/POST /api/workspace, data/workspace.json).
 *  - Uploaded FILE BYTES live only on the server's disk
 *    (data/uploads/<projectId>/). Railway's filesystem is EPHEMERAL
 *    across redeploys, so files are NOT guaranteed permanent yet — the
 *    lobby shows this note, and this file never claims otherwise.
 *    Object storage is a later phase (Phase 2).
 *  - If the server is unreachable, projects/tasks/notes/links still work
 *    from localStorage (offline badge shows); file upload needs the server.
 *
 * NOT built here (Phase 2, left as seams):
 *  - Members / invitations / permissions per project, Company Admin /
 *    Manager panel, Owner panel, multi-company / white-label settings,
 *    accounts/registration. Roles seam stays: Owner > Company Admin /
 *    Manager > Host > Participant (see server.js isHost/handleHostCmd
 *    and brand.js FS_BRAND).
 *  - Past-meeting history, recordings, summaries, persistent chat in a
 *    project (chat stays inside the live meeting only), SFU / >10
 *    participants, OS mouse control, TURN setup, calendar/scheduling.
 */
(function(){
  "use strict";

  /* ---------- helpers ---------- */
  function $(id){ return document.getElementById(id); }
  function el(tag, cls, text){
    var d = document.createElement(tag);
    if (cls) d.className = cls;
    if (text != null) d.textContent = text;
    return d;
  }
  function escHtml(s){
    return String(s == null ? "" : s).replace(/[&<>"']/g, function(c){
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function uid(p){ return (p || "id") + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function fmtDate(ts){
    try {
      return new Intl.DateTimeFormat("ar", { day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(ts));
    } catch (e) { try { return new Date(ts).toLocaleString(); } catch (e2) { return ""; } }
  }
  function fmtSize(n){
    if (window.FSM && window.FSM.fmtFileSize) return window.FSM.fmtFileSize(n);
    n = Number(n) || 0;
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1).replace(/\.0$/, "") + " KB";
    return (n / (1024 * 1024)).toFixed(1).replace(/\.0$/, "") + " MB";
  }
  function identity(){
    try { var s = JSON.parse(localStorage.getItem("tfs-identity") || "null"); if (s && s.name) return s; } catch (e) {}
    try { var u = window.FSM && window.FSM.getUser ? window.FSM.getUser() : null; if (u && u.name) return u; } catch (e) {}
    return { name: wsT("ws.teamMember", "عضو الفريق"), email: "" };
  }

  /* FS-UI3-STEP5: i18n for JS-set strings (Arabic fallback if i18n.js is
     absent) + coloured avatars (deterministic colour per name, same palette
     as the meeting empty-state). */
  function wsT(k, fb){ try { if (window.fsmT) return window.fsmT(k, fb); } catch (e) {} return fb; }
  function wsTf(k, fb, vars){ try { if (window.fsmTf) return window.fsmTf(k, fb, vars); } catch (e) {} var s = fb; Object.keys(vars || {}).forEach(function(v){ s = s.split("{" + v + "}").join(String(vars[v] == null ? "" : vars[v])); }); return s; }
  function taskStatusLabel(k){
    return k === "doing" ? wsT("ws.statusDoing", "قيد التنفيذ") : k === "done" ? wsT("ws.statusDone", "مكتمل") : wsT("ws.statusTodo", "قيد الانتظار");
  }
  var AV_CLASSES = ["av-gold", "av-blue", "av-green", "av-rose", "av-teal", "av-gray"];
  function avatarClass(name){
    var h = 0, s = String(name || "?");
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return AV_CLASSES[h % AV_CLASSES.length];
  }
  function avatarEl(name, cls){
    var a = el("span", "mini-av " + avatarClass(name) + (cls ? " " + cls : ""));
    a.textContent = String(name || "?").trim().charAt(0) || "؟";
    return a;
  }

  /* ---------- constants (same numbers as server.js — keep in sync) ---------- */
  var LS_KEY = "tfs-workspace-v1";
  var GENERAL_ID = "general";
  var MAX_FILE_BYTES = 10 * 1024 * 1024;      // 10 MB per file
  var MAX_PROJECT_BYTES = 50 * 1024 * 1024;   // 50 MB per project
  var MAX_FILES_PER_PROJECT = 20;
  var ALLOWED_EXTS = ["jpg", "jpeg", "png", "webp", "gif", "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "md", "zip"];
  var BLOCKED_HINT = "الملفات التنفيذية (.exe وغيرها) محظورة."; // text replaced at runtime via wsT("ws.blockedHint") in validateFileClient
  var COLORS = {
    gold:   { label: "ذهبي",   hex: "#e3c878" },
    blue:   { label: "أزرق",   hex: "#38bdf8" },
    green:  { label: "أخضر",   hex: "#34d399" },
    purple: { label: "بنفسجي", hex: "#a78bfa" }
  };
  var TASK_STATUS = { todo: "قيد الانتظار", doing: "قيد التنفيذ", done: "مكتمل" };
  var PAGE_SIZE = 8;

  /* ---------- state ---------- */
  var wsData = { version: 1, projects: [] };
  var serverOnline = false;
  var serverSaveT = null;
  var openProjectId = "";
  var currentTab = "overview";
  var taskFilter = "all";
  var lobbyQuery = "";
  var lobbyFilter = "all"; // all | recent (updated in the last 30 days)
  var projQuery = "";
  var shownCount = PAGE_SIZE;
  var pendingUploadProjectId = "";
  var currentRoomProjectId = "";   // project of the meeting we are in ("" = none yet)
  var formColor = "gold";
  var editingNoteId = "";

  /* ---------- inline SVG icons (line-style, currentColor) ---------- */
  var IC = {
    folder: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.2 3.9A2 2 0 0 0 7.52 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>',
    file: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg>',
    image: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>',
    pdf: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M9 13h6M9 17h4"/></svg>',
    download: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>',
    trash: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>',
    link: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>',
    external: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>',
    check: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
    edit: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>',
    eye: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',
    play: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 3 20 12 6 21 6 3"/></svg>',
    search: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>',
    plus: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14"/></svg>',
    upload: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5"/><path d="M12 3v12"/></svg>',
    checkSquare: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="m9 12 2 2 4-4"/></svg>',
    note: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>',
    doc: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M9 12.5h6M9 16.5h4"/></svg>',
    sheet: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M8 12h8M8 16h5"/></svg>',
    ppt: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M9 13h6M9 17h6"/></svg>',
    txt: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M9 12h6M9 16h6"/></svg>',
    zip: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="18" height="14" rx="2"/><path d="M3 10h18M8 6V4.5A1.5 1.5 0 0 1 9.5 3h5A1.5 1.5 0 0 1 16 4.5V6"/></svg>',
  };
  function fileIcon(name){
    var ext = String(name || "").split(".").pop().toLowerCase();
    if (["jpg", "jpeg", "png", "webp", "gif"].indexOf(ext) !== -1) return IC.image;
    if (ext === "pdf") return IC.pdf;
    if (ext === "doc" || ext === "docx") return IC.doc;
    if (ext === "xls" || ext === "xlsx") return IC.sheet;
    if (ext === "ppt" || ext === "pptx") return IC.ppt;
    if (ext === "txt" || ext === "md") return IC.txt;
    if (ext === "zip") return IC.zip;
    return IC.file;
  }
  function isPreviewable(name){
    var ext = String(name || "").split(".").pop().toLowerCase();
    return ["jpg", "jpeg", "png", "webp", "gif", "pdf"].indexOf(ext) !== -1;
  }

  /* ---------- toast (own container: the room #toasts lives inside the
     hidden room view, so lobby messages would never be seen) ---------- */
  function wsToast(text, kind){
    var box = $("wsToasts");
    if (!box){
      box = el("div", "ws-toasts"); box.id = "wsToasts"; box.setAttribute("aria-live", "polite");
      document.body.appendChild(box);
    }
    var d = el("div", "toast" + (kind ? " " + kind : ""), text);
    box.appendChild(d);
    setTimeout(function(){ if (d.parentNode) d.parentNode.removeChild(d); }, 5000);
  }
  function fsmToast(text, kind){
    try { if (window.FSM && window.FSM.showToast) { window.FSM.showToast(text, kind); return; } } catch (e) {}
    wsToast(text, kind);
  }

  /* ---------- store: localStorage mirror + server sync ---------- */
  function loadLocal(){
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (!raw) return { version: 1, projects: [] };
      var p = JSON.parse(raw);
      if (!p || !Array.isArray(p.projects)) return { version: 1, projects: [] };
      return p;
    } catch (e) { return { version: 1, projects: [] }; }
  }
  function saveLocal(){
    try { localStorage.setItem(LS_KEY, JSON.stringify(wsData)); } catch (e) {}
  }
  function setOnline(on){
    serverOnline = !!on;
    var b = $("wsOnlineBadge");
    if (!b) return;
    b.textContent = on ? wsT("ws.onlineOn", "متصل بالسيرفر — التغييرات تُحفظ للفريق") : wsT("ws.onlineOff", "غير متصل بالسيرفر — التغييرات محفوظة على هذا الجهاز فقط");
    b.classList.toggle("off", !on);
  }
  function saveServerNow(){
    if (serverSaveT) { clearTimeout(serverSaveT); serverSaveT = null; }
    return fetch("/api/workspace", {
      method: "POST", headers: { "Content-Type": "application/json", "x-tfs-email": identity().email || "" },
      body: JSON.stringify({ projects: wsData.projects, accounts: wsData.accounts || [], asEmail: identity().email || "" })
    }).then(function(r){ if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
    .then(function(){ setOnline(true); })
    .catch(function(){ setOnline(false); });
  }
  function saveServerSoon(){
    if (serverSaveT) clearTimeout(serverSaveT);
    serverSaveT = setTimeout(function(){ saveServerNow(); }, 600);
  }
  function saveAll(){
    saveLocal();
    saveServerSoon();
  }
  function mergeProjects(local, server){
    /* Per project, keep the copy with the later updatedAt. Never drops a
       project that exists on only one side. */
    var byId = {};
    (local || []).forEach(function(p){ if (p && p.id) byId[p.id] = p; });
    (server || []).forEach(function(p){
      if (!p || !p.id) return;
      var old = byId[p.id];
      if (!old || (p.updatedAt || 0) >= (old.updatedAt || 0)) byId[p.id] = p;
    });
    var out = Object.keys(byId).map(function(k){ return byId[k]; });
    out.sort(function(a, b){ return (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0); });
    return out;
  }
  function fetchServer(){
    return fetch("/api/workspace?as=" + encodeURIComponent(identity().email || ""), { headers: { "x-tfs-email": identity().email || "" } }).then(function(r){
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    }).then(function(j){
      setOnline(true);
      var srv = (j && j.workspace && Array.isArray(j.workspace.projects)) ? j.workspace.projects : [];
      var srvAcc = (j && j.workspace && Array.isArray(j.workspace.accounts)) ? j.workspace.accounts : [];
      if (srvAcc.length || (wsData.accounts || []).length){
        var byEmail = {};
        (wsData.accounts || []).forEach(function(a){ if (a && a.email) byEmail[a.email.toLowerCase()] = a; });
        srvAcc.forEach(function(a){ if (a && a.email && (!byEmail[a.email.toLowerCase()] || (a.lastSeenAt || 0) >= (byEmail[a.email.toLowerCase()].lastSeenAt || 0))) byEmail[a.email.toLowerCase()] = a; });
        wsData.accounts = Object.keys(byEmail).map(function(k){ return byEmail[k]; });
      }
      var merged = mergeProjects(wsData.projects, srv);
      var changed = JSON.stringify(merged) !== JSON.stringify(wsData.projects);
      if (changed) { wsData.projects = merged; saveLocal(); renderProjects(); if (openProjectId) renderProjectView(); }
      return true;
    }).catch(function(){ setOnline(false); return false; });
  }
  function touchProject(p){ if (p) p.updatedAt = Date.now(); }
  function getProject(id){
    for (var i = 0; i < wsData.projects.length; i++) if (wsData.projects[i].id === id) return wsData.projects[i];
    return null;
  }
  function ensureGeneralProject(){
    var au = window.__fsmAuthUser;
    if (au && au.role !== "owner" && au.role !== "manager") return null; /* FS-AUTH: general/recordings manager-only */
    var g = getProject(GENERAL_ID);
    if (g) return g;
    g = { id: GENERAL_ID, name: "ملفات الاجتماعات", description: "ملفات اجتماعات بدون مشروع محدد — تُحفظ هنا حتى لا تضيع.", color: "gold", system: true,
          createdAt: Date.now(), createdBy: "النظام", updatedAt: Date.now(), tasks: [], notes: [], links: [], files: [], meetings: [], members: [], permissions: { canStart: true, canShare: true, canManage: true } };
    wsData.projects.unshift(g);
    return g;
  }
  function projectBytes(p){
    return (p.files || []).reduce(function(n, f){ return n + (f.size || 0); }, 0);
  }

  /* ---------- projects list (lobby = History) ---------- */
  function filteredProjects(){
    var q = lobbyQuery.trim().toLowerCase();
    var list = wsData.projects.slice();
    /* The built-in "ملفات الاجتماعات" project stays pinned first; the rest
       are newest-first. Nothing is ever hidden by age. */
    list.sort(function(a, b){
      if (a.id === GENERAL_ID) return -1;
      if (b.id === GENERAL_ID) return 1;
      return (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0);
    });
    if (q) list = list.filter(function(p){
      return (p.name + " " + (p.description || "")).toLowerCase().indexOf(q) !== -1;
    });
    if (lobbyFilter === "recent"){
      var cut = Date.now() - 30 * 24 * 60 * 60 * 1000;
      list = list.filter(function(p){ return (p.updatedAt || p.createdAt || 0) >= cut; });
    }
    return list;
  }
  function renderProjects(){
    var wrap = $("projectsList"); if (!wrap) return;
    var list = filteredProjects();
    var empty = $("wsEmpty");
    if (empty) empty.classList.toggle("hidden", wsData.projects.length > 0);
    wrap.innerHTML = "";
    var shown = list.slice(0, shownCount);
    shown.forEach(function(p){ wrap.appendChild(projectCard(p)); });
    var cnt = $("wsProjectCount");
    if (cnt){
      var n = wsData.projects.length;
      cnt.textContent = n === 1 ? wsT("ws.count1", "مشروع واحد") : n === 2 ? wsT("ws.count2", "مشروعان") : wsTf("ws.countN", "{n} مشاريع", { n: n });
    }
    var more = $("wsShowMoreBtn");
    if (more){
      var rest = list.length - shown.length;
      more.classList.toggle("hidden", rest <= 0);
      if (rest > 0) more.textContent = wsTf("ws.showMore", "عرض المزيد ({n} متبقية)", { n: rest });
    }
  }
  function setLobbyFilterActive(id){
    ["wsFilterAll", "wsFilterRecent"].forEach(function(x){
      var b = $(x); if (b) b.classList.toggle("active", x === id);
    });
  }
  function projectCard(p){
    var tasks = (p.tasks || []);
    var done = tasks.filter(function(t){ return t.status === "done"; }).length;
    var card = el("div", "project-card");
    var hex = (COLORS[p.color] || COLORS.gold).hex;
    card.style.setProperty("--pc", hex);
    var head = el("div", "pc-head");
    head.appendChild(avatarEl(p.name, "pc-avatar"));
    head.appendChild(el("b", "pc-name", p.name));
    if (p.system) head.appendChild(el("span", "pc-sys", wsT("ws.general", "عام")));
    card.appendChild(head);
    if (p.description) card.appendChild(el("p", "pc-desc", p.description));
    var created = fmtDate(p.createdAt);
    var metaText = (p.updatedAt && p.updatedAt !== p.createdAt)
      ? wsTf("ws.cardMeta", "أُنشئ: {created} · آخر نشاط: {updated}", { created: created, updated: fmtDate(p.updatedAt) })
      : wsTf("ws.cardMetaCreated", "أُنشئ: {created}", { created: created });
    card.appendChild(el("p", "pc-meta", metaText));
    var counts = el("p", "pc-counts");
    var filesN = (p.files || []).length;
    var chipF = el("span", "pc-chip");
    chipF.innerHTML = IC.folder;
    chipF.appendChild(document.createTextNode(" " + (filesN === 1 ? wsT("ws.cardFiles1", "ملف واحد") : wsTf("ws.cardFilesN", "{n} ملفات", { n: filesN }))));
    counts.appendChild(chipF);
    var chipT = el("span", "pc-chip");
    chipT.innerHTML = IC.check;
    chipT.appendChild(document.createTextNode(" " + wsTf("ws.cardTasks", "{done}/{total} مهام", { done: done, total: tasks.length })));
    counts.appendChild(chipT);
    card.appendChild(counts);
    var acts = el("div", "pc-actions");
    var openBtn = el("button", "mini-btn", wsT("ws.open", "افتح"));
    openBtn.type = "button";
    openBtn.addEventListener("click", function(){ openProject(p.id); });
    var startBtn = el("button", "mini-btn gold-mini", wsT("ws.startMeeting", "ابدأ اجتماع"));
    startBtn.type = "button";
    startBtn.addEventListener("click", function(){ startMeetingFromProject(p.id); });
    acts.appendChild(openBtn); acts.appendChild(startBtn);
    if (!p.system){
      var delBtn = el("button", "mini-btn danger-mini");
      delBtn.type = "button";
      delBtn.innerHTML = IC.trash;
      delBtn.appendChild(document.createTextNode(" " + wsT("ws.delete", "حذف")));
      delBtn.addEventListener("click", function(){ deleteProject(p.id); });
      acts.appendChild(delBtn);
    }
    card.appendChild(acts);
    return card;
  }
  function showProjectForm(existing){
    var card = $("wsProjectFormCard"); if (!card) return;
    $("wsProjectFormTitle").textContent = existing ? wsT("ws.formTitleEdit", "تعديل المشروع") : wsT("ws.formTitle", "مشروع جديد");
    if (!existing){
      $("wsProjName").value = ""; $("wsProjDesc").value = ""; formColor = "gold";
    }
    renderColorPick();
    var err = $("wsProjectFormErr"); if (err) err.classList.add("hidden");
    card.classList.remove("hidden");
    if (card && typeof card.scrollIntoView === "function") card.scrollIntoView({ behavior: "smooth", block: "center" });
    var nm = $("wsProjName"); if (nm) nm.focus();
  }
  function renderColorPick(){
    var wrap = $("wsColorPick"); if (!wrap) return;
    wrap.innerHTML = "";
    Object.keys(COLORS).forEach(function(key){
      var b = el("button", "color-dot" + (formColor === key ? " sel" : ""));
      b.type = "button"; b.title = COLORS[key].label; b.setAttribute("aria-label", "لون " + COLORS[key].label);
      b.style.background = COLORS[key].hex;
      b.addEventListener("click", function(){ formColor = key; renderColorPick(); });
      wrap.appendChild(b);
    });
  }
  function saveProjectForm(){
    var name = ($("wsProjName").value || "").trim();
    var desc = ($("wsProjDesc").value || "").trim();
    var err = $("wsProjectFormErr");
    if (name.length < 2){
      if (err){ err.textContent = wsT("ws.formErrName", "اكتب اسم المشروع (حرفان على الأقل)."); err.classList.remove("hidden"); }
      return;
    }
    var now = Date.now();
    var p = { id: uid("prj_"), name: name, description: desc, color: formColor, system: false,
              createdAt: now, createdBy: identity().name, updatedAt: now, tasks: [], notes: [], links: [], files: [], meetings: [], members: [], permissions: { canStart: true, canShare: true, canManage: true } };
    wsData.projects.push(p);
    saveAll();
    $("wsProjectFormCard").classList.add("hidden");
    renderProjects();
    wsToast(wsTf("ws.created", "أُنشئ المشروع «{name}» — موجود الآن في قائمة المشاريع.", { name: name }));
    openProject(p.id);
  }
  function deleteProject(id){
    var p = getProject(id);
    if (!p || p.system) return;
    var ok = confirm(wsTf("ws.deleteConfirm", "هل أنت متأكد من حذف مشروع {name}؟ سيتم حذف كل ملفاته ومهامه وملاحظاته وروابطه نهائيًا. هذا الإجراء لا يمكن التراجع عنه.", { name: p.name }));
    if (!ok) return; // without explicit confirm, nothing is deleted — ever
      fetch("/api/workspace/projects/" + encodeURIComponent(id), { method: "DELETE", headers: { "x-tfs-email": identity().email || "" } })
      .then(function(r){ if (!r.ok) throw new Error("HTTP " + r.status); setOnline(true); })
      .catch(function(){ setOnline(false); wsToast(wsT("ws.deleteServerFail", "تعذر حذف المشروع من السيرفر — حُذف من هذا الجهاز فقط، وسيعود عند المزامنة.")); });
    wsData.projects = wsData.projects.filter(function(x){ return x.id !== id; });
    saveLocal();
    if (openProjectId === id){ openProjectId = ""; showLobby(); }
    renderProjects();
    wsToast(wsTf("ws.deleted", "حُذف المشروع «{name}» نهائيًا.", { name: p.name }));
  }
  function startMeetingFromProject(id){
    var p = getProject(id);
    if (!p){ wsToast(wsT("ws.missing", "المشروع غير موجود.")); return; }
    if (!window.FSM || !window.FSM.startProjectMeeting){ wsToast(wsT("ws.meetingNotReady", "الاجتماع غير جاهز بعد — أعد تحميل الصفحة وحاول مرة ثانية.")); return; }
    hideProjectView();
    window.FSM.startProjectMeeting(id);
  }

  /* ---------- project detail view ---------- */
  function showLobby(){
    /* FS-UI3-STEP1: "back to projects" now means the dashboard, never the
       public landing — the Workspace lives behind entry. */
    var pv = $("projectView"); if (pv) pv.classList.add("hidden");
    openProjectId = "";
    if (window.FSM && window.FSM.showDashboard){ window.FSM.showDashboard(); }
    else {
      var dv = $("dashboardView"); if (dv) dv.classList.remove("hidden");
      var lv = $("lobbyView"); if (lv) lv.classList.add("hidden");
      var rv = $("roomView"); if (rv) rv.classList.remove("show");
    }
    renderProjects();
    window.scrollTo(0, 0);
  }
  function hideProjectView(){
    var pv = $("projectView"); if (pv) pv.classList.add("hidden");
  }
  function openProject(id){
    var p = getProject(id);
    if (!p) return;
    openProjectId = id;
    projQuery = "";
    var q = $("wsProjSearch"); if (q) q.value = "";
    taskFilter = "all";
    currentTab = "overview";
    editingNoteId = "";
    enterWorkspace();
    if (window.FSM && window.FSM.setScreen){ window.FSM.setScreen("project"); }
    else {
      var lv = $("lobbyView"); if (lv) lv.classList.add("hidden");
      var dv = $("dashboardView"); if (dv) dv.classList.remove("hidden");
      var rv = $("roomView"); if (rv) rv.classList.remove("show");
      var pv = $("projectView"); if (pv) pv.classList.remove("hidden");
    }
    renderProjectView();
    window.scrollTo(0, 0);
  }
  function renderProjectView(){
    var p = getProject(openProjectId);
    if (!p){ showLobby(); return; }
    $("wsProjTitle").textContent = p.name;
    $("wsProjDescText").textContent = p.description || wsT("ws.projDescEmpty", "بدون وصف.");
    $("wsProjMeta").textContent = p.createdBy
      ? wsTf("ws.projMetaBy", "أُنشئ: {created} · بواسطة {by} · آخر نشاط: {updated}", { created: fmtDate(p.createdAt), by: p.createdBy, updated: fmtDate(p.updatedAt || p.createdAt) })
      : wsTf("ws.projMeta", "أُنشئ: {created} · آخر نشاط: {updated}", { created: fmtDate(p.createdAt), updated: fmtDate(p.updatedAt || p.createdAt) });
    var hex = (COLORS[p.color] || COLORS.gold).hex;
    var title = $("wsProjTitle");
    title.style.borderInlineStart = "5px solid " + hex;
    title.style.paddingInlineStart = "10px";
    document.querySelectorAll(".ws-tabs .tab-btn").forEach(function(b){
      b.classList.toggle("active", b.getAttribute("data-tab") === currentTab);
    });
    ["overview","mytasks","files", "tasks", "notes", "links", "meetings", "members","review"].forEach(function(t){
      var panel = $("wsTab-" + t);
      if (panel) panel.classList.toggle("hidden", t !== currentTab);
    });
    updateTabCounts();
    renderProjectFiles();
    renderTasks();
    renderNotes();
    renderLinks();
    try { if (window.__fsmAdmin){ window.__fsmAdmin.renderMeetings(); window.__fsmAdmin.renderMembers(); } } catch (e) {}
  }
  function updateTabCounts(){
    var p = getProject(openProjectId); if (!p) return;
    $("wsTabFilesCount").textContent = String((p.files || []).length);
    $("wsTabTasksCount").textContent = String((p.tasks || []).length);
    $("wsTabNotesCount").textContent = String((p.notes || []).length);
    $("wsTabLinksCount").textContent = String((p.links || []).length);
    var _mc = $("wsTabMeetingsCount"); if (_mc) _mc.textContent = String((p.meetings || []).length);
    var _mb = $("wsTabMembersCount"); if (_mb) _mb.textContent = String((p.members || []).length);
  }
  function matchesQuery(text){
    var q = projQuery.trim().toLowerCase();
    if (!q) return true;
    return String(text || "").toLowerCase().indexOf(q) !== -1;
  }
  function renderTasks(){
    var p = getProject(openProjectId); if (!p) return;
    var list = $("wsTasksList"); if (!list) return;
    list.innerHTML = "";
    var tasks = (p.tasks || []).slice().sort(function(a, b){ return (b.createdAt || 0) - (a.createdAt || 0); });
    var done = tasks.filter(function(t){ return t.status === "done"; }).length;
    var prog = $("wsTaskProgress");
    if (prog) prog.textContent = tasks.length ? wsTf("ws.taskProgress", "{done} من {total} مهام مكتملة", { done: done, total: tasks.length }) : wsT("ws.noTasks", "لا توجد مهام بعد");
    var shown = tasks.filter(function(t){
      if (!matchesQuery(t.title + " " + (t.details || "") + " " + (t.assignee || ""))) return false;
      if (taskFilter === "open") return t.status !== "done";
      if (taskFilter === "done") return t.status === "done";
      return true;
    });
    var _te = $("wsTasksEmptyWrap"); if (_te) _te.classList.toggle("hidden", shown.length > 0 || tasks.length > 0);
    shown.forEach(function(t){
      var row = el("div", "task-row st-" + (t.status || "todo") + (t.status === "done" ? " done" : ""));
      if (t.assignee) row.appendChild(avatarEl(t.assignee));
      var main = el("div", "task-main");
      main.appendChild(el("b", "task-title", t.title));
      if (t.details) main.appendChild(el("span", "task-details", t.details));
      var meta = [];
      if (t.assignee) meta.push("المسؤول: " + t.assignee);
      if (t.due) meta.push("الاستحقاق: " + t.due);
      meta.push(fmtDate(t.createdAt));
      main.appendChild(el("span", "task-meta", meta.join(" · ")));
      row.appendChild(main);
      var acts = el("div", "task-actions");
      var sel = el("select", "task-status");
      sel.setAttribute("aria-label", "حالة المهمة");
      Object.keys(TASK_STATUS).forEach(function(k){
        var o = el("option", "", taskStatusLabel(k)); o.value = k; if (t.status === k) o.selected = true;
        sel.appendChild(o);
      });
      sel.addEventListener("change", function(){
        t.status = sel.value; touchProject(p); saveAll(); renderTasks(); renderProjects();
      });
      acts.appendChild(sel);
      var del = el("button", "mini-btn danger-mini"); del.type = "button";
      del.innerHTML = IC.trash;
      del.appendChild(document.createTextNode(" " + wsT("ws.delete", "حذف")));
      del.addEventListener("click", function(){
        if (!confirm(wsTf("ws.taskDelete", "حذف المهمة «{title}»؟", { title: t.title }))) return;
        p.tasks = p.tasks.filter(function(x){ return x.id !== t.id; });
        touchProject(p); saveAll(); renderTasks(); renderProjects();
      });
      acts.appendChild(del);
      row.appendChild(acts);
      list.appendChild(row);
    });
    updateTabCounts();
  }
  function renderNotes(){
    var p = getProject(openProjectId); if (!p) return;
    var list = $("wsNotesList"); if (!list) return;
    list.innerHTML = "";
    var notes = (p.notes || []).slice().sort(function(a, b){ return (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0); });
    var shown = notes.filter(function(n){ return matchesQuery(n.text + " " + (n.author || "")); });
    var _ne = $("wsNotesEmptyWrap"); if (_ne) _ne.classList.toggle("hidden", shown.length > 0 || notes.length > 0);
    shown.forEach(function(n){
      var card = el("div", "note-card");
      if (editingNoteId === n.id){
        var ta = el("textarea", "note-edit"); ta.rows = 3; ta.value = n.text; ta.maxLength = 4000;
        card.appendChild(ta);
        var row = el("div", "row");
        var save = el("button", "pill-btn gold", wsT("ws.save", "حفظ")); save.type = "button";
        save.addEventListener("click", function(){
          var v = ta.value.trim();
          if (v.length < 1){ wsToast(wsT("ws.noteEmpty", "الملاحظة فارغة — اكتب شيئًا أو احذفها.")); return; }
          n.text = v; n.updatedAt = Date.now(); editingNoteId = "";
          touchProject(p); saveAll(); renderNotes();
        });
        var cancel = el("button", "mini-btn", wsT("ws.cancel", "إلغاء")); cancel.type = "button";
        cancel.addEventListener("click", function(){ editingNoteId = ""; renderNotes(); });
        row.appendChild(save); row.appendChild(cancel); card.appendChild(row);
      } else {
        card.appendChild(el("p", "note-text", n.text));
        var auth = el("div", "note-author");
        auth.appendChild(avatarEl(n.author || identity().name));
        auth.appendChild(el("span", "note-author-name", n.author || ""));
        auth.appendChild(el("span", "note-author-date", fmtDate(n.updatedAt || n.createdAt)));
        card.appendChild(auth);
        var acts = el("div", "row");
        var editBtn = el("button", "mini-btn"); editBtn.type = "button";
        editBtn.innerHTML = IC.edit;
        editBtn.appendChild(document.createTextNode(" " + wsT("ws.edit", "تعديل")));
        editBtn.addEventListener("click", function(){ editingNoteId = n.id; renderNotes(); });
        var del = el("button", "mini-btn danger-mini"); del.type = "button";
        del.innerHTML = IC.trash;
        del.appendChild(document.createTextNode(" " + wsT("ws.delete", "حذف")));
        del.addEventListener("click", function(){
          if (!confirm(wsT("ws.noteDelete", "حذف هذه الملاحظة؟"))) return;
          p.notes = p.notes.filter(function(x){ return x.id !== n.id; });
          touchProject(p); saveAll(); renderNotes(); renderProjects();
        });
        acts.appendChild(editBtn); acts.appendChild(del); card.appendChild(acts);
      }
      list.appendChild(card);
    });
    updateTabCounts();
  }
  function renderLinks(){
    var p = getProject(openProjectId); if (!p) return;
    var list = $("wsLinksList"); if (!list) return;
    list.innerHTML = "";
    var links = (p.links || []).slice().sort(function(a, b){ return (b.createdAt || 0) - (a.createdAt || 0); });
    var shown = links.filter(function(l){ return matchesQuery(l.title + " " + l.url); });
    var _le = $("wsLinksEmptyWrap"); if (_le) _le.classList.toggle("hidden", shown.length > 0 || links.length > 0);
    shown.forEach(function(l){
      if (!/^https?:\/\//i.test(String(l.url || "").trim())) return;
      var row = el("div", "link-row");
      var ic = el("span", "link-ic"); ic.innerHTML = IC.link; row.appendChild(ic);
      var a = el("a", "link-a"); a.href = l.url; a.target = "_blank"; a.rel = "noopener";
      a.appendChild(document.createTextNode(l.title || l.url));
      row.appendChild(a);
      var open = el("a", "mini-btn"); open.href = l.url; open.target = "_blank"; open.rel = "noopener";
      open.innerHTML = IC.external;
      open.appendChild(document.createTextNode(" " + wsT("ws.openLink", "فتح")));
      row.appendChild(open);
      var del = el("button", "mini-btn danger-mini"); del.type = "button";
      del.innerHTML = IC.trash;
      del.appendChild(document.createTextNode(" " + wsT("ws.delete", "حذف")));
      del.addEventListener("click", function(){
        if (!confirm(wsTf("ws.linkDelete", "حذف الرابط «{title}»؟", { title: l.title || l.url }))) return;
        p.links = p.links.filter(function(x){ return x.id !== l.id; });
        touchProject(p); saveAll(); renderLinks(); renderProjects();
      });
      row.appendChild(del);
      row.appendChild(el("span", "link-meta", fmtDate(l.createdAt)));
      list.appendChild(row);
    });
    updateTabCounts();
  }

  /* ---------- files ---------- */
  function fileExt(name){ return String(name || "").split(".").pop().toLowerCase(); }
  function validateFileClient(file, project){
    var ext = fileExt(file.name);
    if (ALLOWED_EXTS.indexOf(ext) === -1){
      return wsTf("ws.validateType", "نوع الملف غير مسموح: {ext} — المسموح: صور، PDF، Word، Excel، PowerPoint، نص، ZIP. {hint}", { ext: ext || "بدون امتداد", hint: wsT("ws.blockedHint", BLOCKED_HINT) });
    }
    if (file.size > MAX_FILE_BYTES) return wsTf("ws.validateSize", "الملف «{name}» أكبر من 10MB — الحد الأقصى 10MB لكل ملف.", { name: file.name });
    if ((project.files || []).length >= MAX_FILES_PER_PROJECT) return wsT("ws.validateCount", "وصل المشروع للحد الأقصى: 20 ملفًا. احذف ملفًا قديمًا حتى تضيف جديدًا.");
    if (projectBytes(project) + file.size > MAX_PROJECT_BYTES) return wsT("ws.validateBytes", "وصل المشروع للحد الأقصى: 50MB إجمالي. احذف ملفات قديمة حتى تضيف جديدًا.");
    return "";
  }
  function isRecordingFile(f, project){
    if (!f) return false;
    if (f.kind === "recording" || /^recording-.*\.(webm|mp4)$/i.test(f.name || "")) return true;
    return !!((project && project.meetings) || []).some(function(m){ return m.recording && m.recording.fileId === f.id; });
  }
  function canSeeFile(f, project){
    if (!isRecordingFile(f, project)) return true;
    var em = (identity().email || "").toLowerCase();
    var acct = (wsData.accounts || []).filter(function(a){ return (a.email || "").toLowerCase() === em; })[0];
    if (acct && (acct.role === "owner" || acct.role === "manager")) return true;
    if (project && (project.members || []).some(function(m){ return (m.email || "").toLowerCase() === em && (m.role === "owner" || m.role === "manager"); })) return true;
    if ((f.uploaderEmail || "").toLowerCase() === em && em) return true;
    return !!(f.uploader && f.uploader === identity().name);
  }
  function fileUrl(f){ var em = identity().email || ""; return f.url + (f.url.indexOf("?") === -1 ? "?" : "&") + "as=" + encodeURIComponent(em); }
  function fileRow(f, project){
    var row = el("div", "file-row");
    if (isPreviewable(f.name) && /\.(jpg|jpeg|png|webp|gif)$/i.test(f.name)){
      var img = el("img", "file-thumb"); img.src = fileUrl(f); img.alt = f.name; img.loading = "lazy";
      img.addEventListener("click", function(){ window.open(fileUrl(f), "_blank", "noopener"); });
      row.appendChild(img);
    } else {
      var ic = el("span", "file-ic"); ic.innerHTML = fileIcon(f.name); row.appendChild(ic);
    }
    var main = el("div", "file-main");
    main.appendChild(el("b", "file-name", f.name));
    main.appendChild(el("span", "file-meta", fmtSize(f.size) + " · " + (f.uploader || wsT("ws.teamMember", "عضو الفريق")) + " · " + fmtDate(f.createdAt)));
    row.appendChild(main);
    var acts = el("div", "file-actions");
    if (isPreviewable(f.name)){
      var prev = el("a", "mini-btn"); prev.href = fileUrl(f); prev.target = "_blank"; prev.rel = "noopener";
      prev.innerHTML = IC.eye;
      prev.appendChild(document.createTextNode(" " + wsT("ws.preview", "معاينة")));
      acts.appendChild(prev);
    }
    var dl = el("a", "mini-btn"); dl.href = fileUrl(f) + "&download=1";
    dl.innerHTML = IC.download;
    dl.appendChild(document.createTextNode(" " + wsT("ws.download", "تنزيل")));
    acts.appendChild(dl);
    var del = el("button", "mini-btn danger-mini"); del.type = "button";
    del.innerHTML = IC.trash;
    del.appendChild(document.createTextNode(" " + wsT("ws.delete", "حذف")));
    del.addEventListener("click", function(){ deleteFile(f.id, project.id); });
    acts.appendChild(del);
    row.appendChild(acts);
    return row;
  }
  function renderProjectFiles(){
    var p = getProject(openProjectId); if (!p) return;
    var list = $("wsProjFilesList"); if (!list) return;
    list.innerHTML = "";
    var files = (p.files || []).filter(function(f){ return canSeeFile(f, p); }).slice().sort(function(a, b){ return (b.createdAt || 0) - (a.createdAt || 0); });
    var shown = files.filter(function(f){ return matchesQuery(f.name + " " + (f.uploader || "")); });
    var _fe = $("wsProjFilesEmptyWrap"); if (_fe) _fe.classList.toggle("hidden", shown.length > 0 || files.length > 0);
    shown.forEach(function(f){ list.appendChild(fileRow(f, p)); });
    updateTabCounts();
    var note = $("wsProjFilesNote");
    if (note) note.textContent = wsTf("ws.filesNote", "حد 10MB لكل ملف، 20 ملفًا و50MB لكل مشروع — المستخدم الآن: {used} / 50MB.", { used: fmtSize(projectBytes(p)) });
  }
  function renderRoomFiles(){
    var list = $("roomFilesList"); if (!list) return;
    list.innerHTML = "";
    var p = getProject(currentRoomProjectId || GENERAL_ID);
    var files = p ? (p.files || []).filter(function(f){ return canSeeFile(f, p); }).slice().sort(function(a, b){ return (b.createdAt || 0) - (a.createdAt || 0); }) : [];
    $("roomFilesCount").textContent = String(files.length);
    var hint = $("roomFilesHint");
    if (hint){
      hint.style.display = "";
      hint.textContent = (p && currentRoomProjectId && currentRoomProjectId !== GENERAL_ID)
        ? wsTf("ws.roomFilesDestProject", "ملفات هذا الاجتماع تُحفظ في مشروع «{name}».", { name: p.name })
        : wsT("ws.roomFilesDestGeneral", "ملفات هذا الاجتماع تُحفظ في «ملفات الاجتماعات».");
    }
    files.forEach(function(f){ list.appendChild(fileRow(f, p)); });
  }
  function uploadFiles(fileList, projectId){
    var project = getProject(projectId) || ensureGeneralProject();
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    var okCount = 0, errs = [];
    var chain = Promise.resolve();
    files.forEach(function(file){
      chain = chain.then(function(){
        var err = validateFileClient(file, project);
        if (err){ errs.push(err); return; }
        var fd = new FormData();
        fd.append("file", file);
        fd.append("projectId", project.id);
        fd.append("uploader", identity().name);
        fd.append("uploaderEmail", identity().email || "");
        return fetch("/api/files", { method: "POST", body: fd }).then(function(r){
          return r.json().then(function(j){ return { r: r, j: j }; });
        }).then(function(out){
          if (!out.r.ok || !out.j || !out.j.ok || !out.j.file) throw new Error(out.r.status === 413 ? wsTf("ws.uploadTooBig", "«{name}» أكبر من الحد المسموح.", { name: file.name }) : wsTf("ws.uploadFail", "تعذر رفع «{name}». حاول مرة ثانية.", { name: file.name }));
          var meta = out.j.file;
          if (!project.files.some(function(x){ return x.id === meta.id; })) project.files.push(meta);
          /* FS-PROJROOM: file activity in the project room log */
          try { fetch("/api/projects/" + encodeURIComponent(project.id) + "/action", { method: "POST",
            headers: { "Content-Type": "application/json", "x-tfs-email": identity().email || "" },
            body: JSON.stringify({ action: "log", kind: "file", text: "أرفق ملفًا: " + meta.name,
              email: identity().email || "", name: identity().name }) }).catch(function(){}); } catch (e) {}
          touchProject(project);
          okCount++;
          /* Broadcast to the room (if this file belongs to the live meeting's
             project) so everyone refreshes their panel + sees it in chat. */
          try {
            if (window.FSM && window.FSM.isInRoom && window.FSM.isInRoom() && window.FSM.getActiveProjectId() === project.id){
              window.FSM.roomSend({ type: "file-shared", file: meta, projectId: project.id });
              window.FSM.addSystemMsg(wsTf("ws.sharedFile", "أرفق {uploader} ملفًا: {name} ({size})", { uploader: meta.uploader || wsT("ws.teamMember", "عضو الفريق"), name: meta.name, size: fmtSize(meta.size) }));
            }
          } catch (e) {}
        }).catch(function(e){ errs.push(e.message || String(e)); });
      });
    });
    chain.then(function(){
      saveAll();
      renderProjects();
      renderProjectFiles();
      renderRoomFiles();
      if (okCount === 1) fsmToast(wsTf("ws.uploaded1", "تم رفع ملف واحد إلى مشروع «{name}».", { name: project.name }));
      else if (okCount > 1) fsmToast(wsTf("ws.uploadedN", "تم رفع {n} ملفات إلى مشروع «{name}».", { n: okCount, name: project.name }));
      errs.forEach(function(m){ wsToast(m); });
    });
  }
  function deleteFile(fileId, projectId){
    var project = getProject(projectId);
    if (!project) return;
    var f = (project.files || []).filter(function(x){ return x.id === fileId; })[0];
    if (!f) return;
    if (!confirm(wsTf("ws.fileDelete", "حذف الملف «{name}» من المشروع؟", { name: f.name }))) return;
    fetch("/api/files/" + encodeURIComponent(fileId), { method: "DELETE", headers: { "x-tfs-email": identity().email || "" } })
      .then(function(r){ if (!r.ok) throw new Error("HTTP " + r.status); setOnline(true); })
      .catch(function(){ setOnline(false); wsToast(wsT("ws.fileDeleteServerFail", "تعذر حذف الملف من السيرفر — حُذف من هذا الجهاز فقط.")); });
    project.files = project.files.filter(function(x){ return x.id !== fileId; });
    touchProject(project);
    saveAll();
    renderProjectFiles();
    renderRoomFiles();
    renderProjects();
    try {
      if (window.FSM && window.FSM.isInRoom && window.FSM.isInRoom() && window.FSM.getActiveProjectId() === projectId){
        window.FSM.roomSend({ type: "file-deleted", fileId: fileId, projectId: projectId });
      }
    } catch (e) {}
    wsToast(wsTf("ws.fileDeleted", "حُذف الملف «{name}».", { name: f.name }));
  }

  /* ---------- room integration (hooks called by app.js) ---------- */
  function onRoomEnter(d){
    enterWorkspace();
    try {
      currentRoomProjectId = (window.FSM && window.FSM.getActiveProjectId && window.FSM.getActiveProjectId()) || GENERAL_ID;
    } catch (e) { currentRoomProjectId = GENERAL_ID; }
    var chip = $("roomProjectChip");
    var p = getProject(currentRoomProjectId);
    if (chip){
      if (p && currentRoomProjectId !== GENERAL_ID){
        chip.classList.remove("hidden");
        var nm = $("roomProjectName"); if (nm) nm.textContent = p.name;
      } else {
        chip.classList.add("hidden");
      }
    }
    renderRoomFiles();
  }
  function onRoomLeave(){
    currentRoomProjectId = "";
    var chip = $("roomProjectChip"); if (chip) chip.classList.add("hidden");
    var list = $("roomFilesList"); if (list) list.innerHTML = "";
    var c = $("roomFilesCount"); if (c) c.textContent = "0";
  }
  function onRemoteFileShared(d){
    if (!d || !d.file || !d.file.id) return;
    /* Defence in depth: only accept server-generated file URLs over the
       room channel — a peer must not inject an arbitrary href/src. */
    if (!/^\/api\/files\//.test(String(d.file.url || ""))) return;
    var pid = d.projectId || d.file.projectId || currentRoomProjectId || GENERAL_ID;
    var p = getProject(pid);
    if (!p) return;
    if (!p.files.some(function(x){ return x.id === d.file.id; })){
      p.files.push(d.file); touchProject(p); saveLocal();
    }
    renderRoomFiles();
    if (openProjectId === pid) renderProjectFiles();
    renderProjects();
  }
  function onRemoteFileDeleted(d){
    if (!d || !d.fileId) return;
    var pid = d.projectId || currentRoomProjectId || GENERAL_ID;
    var p = getProject(pid);
    if (!p) return;
    p.files = (p.files || []).filter(function(x){ return x.id !== d.fileId; });
    touchProject(p); saveLocal();
    renderRoomFiles();
    if (openProjectId === pid) renderProjectFiles();
    renderProjects();
  }
  /* ---------- FS-UI3-STEP1: entry gate ----------
     Nothing Workspace-related loads, renders or fetches before the user
     enters (name + email) — the public landing must never show project
     data. enterWorkspace() runs the old boot exactly once; leaveWorkspace()
     clears the rendered list so a logged-out screen shows nothing. */
  var wsEntered = false;
  function enterWorkspace(){
    if (wsEntered){ renderProjects(); return; }
    wsEntered = true;
    wsData = loadLocal();
    ensureGeneralProject();
    saveLocal();
    renderProjects();
    setOnline(false);
    fetchServer();
  }
  function leaveWorkspace(){
    wsEntered = false;
    openProjectId = "";
    currentRoomProjectId = "";
    ["projectsList","wsProjFilesList","wsTasksList","wsNotesList","wsLinksList","roomFilesList"].forEach(function(id){
      var el = $(id); if (el) el.innerHTML = "";
    });
    ["wsProjTitle","wsProjDescText","wsProjMeta","wsProjectCount","roomFilesCount"].forEach(function(id){
      var el = $(id); if (el) el.textContent = id === "roomFilesCount" ? "0" : "";
    });
    var pv = $("projectView"); if (pv) pv.classList.add("hidden");
    var em = $("wsEmpty"); if (em) em.classList.add("hidden");
    var chip = $("roomProjectChip"); if (chip) chip.classList.add("hidden");
  }
  window.__fsmWorkspace = {
    enter: enterWorkspace,
    leave: leaveWorkspace,
    openProject: openProject,
    isEntered: function(){ return wsEntered; },
    getData: function(){ if (!wsData.accounts) wsData.accounts = []; return wsData; },
    getProject: getProject,
    getOpenProjectId: function(){ return openProjectId; },
    saveAll: saveAll,
    renderProjects: renderProjects,
    renderProjectView: renderProjectView,
    startMeetingFromProject: startMeetingFromProject,
    setCurrentTab: function(t){ currentTab = t; }
  };
  window.__fsmHooks = {
    "room-enter": onRoomEnter,
    "room-leave": onRoomLeave,
    "file-shared": onRemoteFileShared,
    "file-deleted": onRemoteFileDeleted
  };

  /* ---------- wiring + init ---------- */
  function wire(id, evt, fn){
    var n = $(id); if (n) n.addEventListener(evt, fn);
  }
  function pickFiles(projectId){
    pendingUploadProjectId = projectId || GENERAL_ID;
    var inp = $("wsFileInput");
    if (!inp){ wsToast(wsT("ws.noFileSupport", "اختيار الملفات غير متاح هنا.")); return; }
    inp.value = "";
    inp.click();
  }
  function init(){
    var inp = $("wsFileInput");
    if (inp){
      inp.setAttribute("accept", ".jpg,.jpeg,.png,.webp,.gif,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.md,.zip");
      inp.addEventListener("change", function(){
        /* Target project, in priority order: the button that opened the
           picker (pendingUploadProjectId) — else the live meeting's project
           when we are inside a room — else the open project view — else
           the built-in "ملفات الاجتماعات" project. Nothing is ever
           uploaded to nowhere. */
        var inRoom = false;
        try { inRoom = !!(window.FSM && window.FSM.isInRoom && window.FSM.isInRoom()); } catch (e) {}
        var target = pendingUploadProjectId || (inRoom ? (currentRoomProjectId || GENERAL_ID) : (openProjectId || GENERAL_ID));
        uploadFiles(inp.files, target);
        pendingUploadProjectId = "";
        inp.value = "";
      });
    }
    wire("wsNewProjectBtn", "click", function(){ showProjectForm(null); });
    wire("wsEmptyNewBtn", "click", function(){ showProjectForm(null); });
    wire("wsSaveProjectBtn", "click", saveProjectForm);
    wire("wsCancelProjectBtn", "click", function(){ $("wsProjectFormCard").classList.add("hidden"); });
    wire("wsShowMoreBtn", "click", function(){ shownCount += PAGE_SIZE; renderProjects(); });
    wire("wsBackBtn", "click", showLobby);
    wire("wsProjStartBtn", "click", function(){ if (openProjectId) startMeetingFromProject(openProjectId); });
    wire("wsProjStartBtn2", "click", function(){ if (openProjectId) startMeetingFromProject(openProjectId); });
    wire("attachBtn", "click", function(){ pickFiles(currentRoomProjectId || GENERAL_ID); });
    wire("roomUploadBtn", "click", function(){ pickFiles(currentRoomProjectId || GENERAL_ID); });
    wire("wsProjUploadBtn", "click", function(){ pickFiles(openProjectId || GENERAL_ID); });
    wire("openProjectBtn", "click", function(){
      var pid = currentRoomProjectId;
      if (!pid) return;
      var _p = getProject(pid);
      var _pn = _p ? _p.name : "المشروع";
      if (!confirm(wsTf("ws.openProjectConfirm", "ستغادر الاجتماع وتفتح مشروع «{name}». الاجتماع يبقى يعمل لبقية الفريق، لكنك ستخرج منه. هل تريد المتابعة؟", { name: _pn }))) return;
      try { if (window.FSM) window.FSM.leaveRoom({ returnTo: "project", returnProjectId: pid }); } catch (e) { openProject(pid); }
    });
    wire("wsFilterAll", "click", function(){ lobbyFilter = "all"; setLobbyFilterActive("wsFilterAll"); shownCount = PAGE_SIZE; renderProjects(); });
    wire("wsFilterRecent", "click", function(){ lobbyFilter = "recent"; setLobbyFilterActive("wsFilterRecent"); shownCount = PAGE_SIZE; renderProjects(); });
    var search = $("wsSearch");
    if (search) search.addEventListener("input", function(){
      lobbyQuery = search.value || ""; shownCount = PAGE_SIZE; renderProjects();
    });
    var psearch = $("wsProjSearch");
    if (psearch) psearch.addEventListener("input", function(){
      projQuery = psearch.value || ""; renderProjectView();
    });
    document.querySelectorAll(".ws-tabs .tab-btn").forEach(function(b){
      b.addEventListener("click", function(){
        currentTab = b.getAttribute("data-tab") || "files";
        renderProjectView();
      });
    });
    document.querySelectorAll(".ws-filter-row [data-filter]").forEach(function(b){
      b.addEventListener("click", function(){
        taskFilter = b.getAttribute("data-filter") || "all";
        document.querySelectorAll(".ws-filter-row [data-filter]").forEach(function(x){
          x.classList.toggle("active", x === b);
        });
        renderTasks();
      });
    });
    wire("wsTaskForm", "submit", function(ev){
      ev.preventDefault();
      var p = getProject(openProjectId); if (!p) return;
      var title = ($("wsTaskTitle").value || "").trim();
      if (title.length < 2){ wsToast(wsT("ws.taskTitleShort", "اكتب عنوان المهمة (حرفان على الأقل).")); return; }
      p.tasks.push({ id: uid("tsk_"), title: title,
        details: ($("wsTaskDetails").value || "").trim(),
        assignee: ($("wsTaskAssignee").value || "").trim(),
        status: $("wsTaskStatus").value || "todo",
        due: $("wsTaskDue").value || "",
        createdAt: Date.now() });
      touchProject(p); saveAll();
      $("wsTaskTitle").value = ""; $("wsTaskDetails").value = ""; $("wsTaskAssignee").value = ""; $("wsTaskDue").value = ""; $("wsTaskStatus").value = "todo";
      renderTasks(); renderProjects();
    });
    wire("wsNoteForm", "submit", function(ev){
      ev.preventDefault();
      var p = getProject(openProjectId); if (!p) return;
      var text = ($("wsNoteText").value || "").trim();
      if (text.length < 1){ wsToast(wsT("ws.noteFirst", "اكتب الملاحظة أولًا.")); return; }
      var now = Date.now();
      p.notes.push({ id: uid("nte_"), text: text,
        author: ($("wsNoteAuthor").value || "").trim() || identity().name,
        createdAt: now, updatedAt: now });
      touchProject(p); saveAll();
      $("wsNoteText").value = "";
      renderNotes(); renderProjects();
    });
    wire("wsLinkForm", "submit", function(ev){
      ev.preventDefault();
      var p = getProject(openProjectId); if (!p) return;
      var title = ($("wsLinkTitle").value || "").trim();
      var url = ($("wsLinkUrl").value || "").trim();
      if (!/^https?:\/\/.+/i.test(url)){
        wsToast(wsT("ws.linkBad", "الرابط غير صحيح — يجب أن يبدأ بـ http:// أو https://"));
        var u = $("wsLinkUrl"); if (u) { u.style.borderColor = "var(--danger)"; setTimeout(function(){ u.style.borderColor = ""; }, 1600); }
        return;
      }
      p.links.push({ id: uid("lnk_"), title: title || url, url: url, createdAt: Date.now() });
      touchProject(p); saveAll();
      $("wsLinkTitle").value = ""; $("wsLinkUrl").value = "";
      renderLinks(); renderProjects();
    });

    /* FS-UI3-STEP5: re-translate dynamic Workspace strings when the
       language flips (applyLang dispatches fsm-lang). */
    window.addEventListener("fsm-lang", function(){
      setOnline(serverOnline);
      renderProjects();
      if (openProjectId) renderProjectView();
    });

    /* Boot (FS-UI3-STEP1): wiring only. Data boot (local + server merge)
       is gated behind enterWorkspace() — it runs only after entry, so the
       public landing never fetches or renders any Workspace data. */
  }
  if (document.readyState === "loading"){
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
