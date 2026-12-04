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
    return { name: "عضو الفريق", email: "" };
  }

  /* ---------- constants (same numbers as server.js — keep in sync) ---------- */
  var LS_KEY = "tfs-workspace-v1";
  var GENERAL_ID = "general";
  var MAX_FILE_BYTES = 10 * 1024 * 1024;      // 10 MB per file
  var MAX_PROJECT_BYTES = 50 * 1024 * 1024;   // 50 MB per project
  var MAX_FILES_PER_PROJECT = 20;
  var ALLOWED_EXTS = ["jpg", "jpeg", "png", "webp", "gif", "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "md", "zip"];
  var BLOCKED_HINT = "الملفات التنفيذية (.exe وغيرها) محظورة.";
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
  var currentTab = "files";
  var taskFilter = "all";
  var lobbyQuery = "";
  var projQuery = "";
  var shownCount = PAGE_SIZE;
  var pendingUploadProjectId = "";
  var currentRoomProjectId = "";   // project of the meeting we are in ("" = none yet)
  var formColor = "gold";
  var editingNoteId = "";

  /* ---------- inline SVG icons (line-style, currentColor) ---------- */
  var IC = {
    folder: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.2 3.9A2 2 0 0 0 7.52 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>',
    file: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg>',
    image: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>',
    pdf: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M9 13h6M9 17h4"/></svg>',
    download: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>',
    trash: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>',
    link: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>',
    external: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>',
    check: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
    edit: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>',
    eye: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',
    play: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 3 20 12 6 21 6 3"/></svg>'
  };
  function fileIcon(name){
    var ext = String(name || "").split(".").pop().toLowerCase();
    if (["jpg", "jpeg", "png", "webp", "gif"].indexOf(ext) !== -1) return IC.image;
    if (ext === "pdf") return IC.pdf;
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
    b.textContent = on ? "متصل بالسيرفر — التغييرات تُحفظ للفريق" : "غير متصل بالسيرفر — التغييرات محفوظة على هذا الجهاز فقط";
    b.classList.toggle("off", !on);
  }
  function saveServerNow(){
    if (serverSaveT) { clearTimeout(serverSaveT); serverSaveT = null; }
    return fetch("/api/workspace", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projects: wsData.projects })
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
    return fetch("/api/workspace").then(function(r){
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    }).then(function(j){
      setOnline(true);
      var srv = (j && j.workspace && Array.isArray(j.workspace.projects)) ? j.workspace.projects : [];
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
    var g = getProject(GENERAL_ID);
    if (g) return g;
    g = { id: GENERAL_ID, name: "ملفات الاجتماعات", description: "ملفات اجتماعات بدون مشروع محدد — تُحفظ هنا حتى لا تضيع.", color: "gold", system: true,
          createdAt: Date.now(), createdBy: "النظام", updatedAt: Date.now(), tasks: [], notes: [], links: [], files: [] };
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
    var more = $("wsShowMoreBtn");
    if (more){
      var rest = list.length - shown.length;
      more.classList.toggle("hidden", rest <= 0);
      if (rest > 0) more.textContent = "عرض المزيد (" + rest + " متبقية)";
    }
  }
  function projectCard(p){
    var open = (p.tasks || []).filter(function(t){ return t.status !== "done"; }).length;
    var card = el("div", "project-card");
    var hex = (COLORS[p.color] || COLORS.gold).hex;
    card.style.borderInlineStartColor = hex;
    var dot = el("span", "pc-dot"); dot.style.background = hex; dot.title = (COLORS[p.color] || COLORS.gold).label;
    var head = el("div", "pc-head"); head.appendChild(dot);
    head.appendChild(el("b", "pc-name", p.name));
    if (p.system) head.appendChild(el("span", "pc-sys", "عام"));
    card.appendChild(head);
    if (p.description) card.appendChild(el("p", "pc-desc", p.description));
    card.appendChild(el("p", "pc-meta", "أُنشئ: " + fmtDate(p.createdAt) + (p.updatedAt && p.updatedAt !== p.createdAt ? " · آخر نشاط: " + fmtDate(p.updatedAt) : "")));
    var counts = el("p", "pc-counts");
    counts.textContent = "الملفات: " + (p.files || []).length + " · المهام: " + (p.tasks || []).length + " · المفتوحة: " + open;
    card.appendChild(counts);
    var acts = el("div", "pc-actions");
    var openBtn = el("button", "mini-btn", "افتح");
    openBtn.type = "button";
    openBtn.addEventListener("click", function(){ openProject(p.id); });
    var startBtn = el("button", "mini-btn gold-mini", "ابدأ اجتماع");
    startBtn.type = "button";
    startBtn.addEventListener("click", function(){ startMeetingFromProject(p.id); });
    acts.appendChild(openBtn); acts.appendChild(startBtn);
    if (!p.system){
      var delBtn = el("button", "mini-btn danger-mini", "حذف");
      delBtn.type = "button";
      delBtn.addEventListener("click", function(){ deleteProject(p.id); });
      acts.appendChild(delBtn);
    }
    card.appendChild(acts);
    return card;
  }
  function showProjectForm(existing){
    var card = $("wsProjectFormCard"); if (!card) return;
    $("wsProjectFormTitle").textContent = existing ? "تعديل المشروع" : "مشروع جديد";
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
      if (err){ err.textContent = "اكتب اسم المشروع (حرفان على الأقل)."; err.classList.remove("hidden"); }
      return;
    }
    var now = Date.now();
    var p = { id: uid("prj_"), name: name, description: desc, color: formColor, system: false,
              createdAt: now, createdBy: identity().name, updatedAt: now, tasks: [], notes: [], links: [], files: [] };
    wsData.projects.push(p);
    saveAll();
    $("wsProjectFormCard").classList.add("hidden");
    renderProjects();
    wsToast("أُنشئ المشروع «" + name + "» — موجود الآن في قائمة المشاريع.");
    openProject(p.id);
  }
  function deleteProject(id){
    var p = getProject(id);
    if (!p || p.system) return;
    var ok = confirm("هل أنت متأكد من حذف مشروع " + p.name + "؟ سيتم حذف كل ملفاته ومهامه وملاحظاته وروابطه نهائيًا. هذا الإجراء لا يمكن التراجع عنه.");
    if (!ok) return; // without explicit confirm, nothing is deleted — ever
    fetch("/api/workspace/projects/" + encodeURIComponent(id), { method: "DELETE" })
      .then(function(r){ if (!r.ok) throw new Error("HTTP " + r.status); setOnline(true); })
      .catch(function(){ setOnline(false); wsToast("تعذر حذف المشروع من السيرفر — حُذف من هذا الجهاز فقط، وسيعود عند المزامنة."); });
    wsData.projects = wsData.projects.filter(function(x){ return x.id !== id; });
    saveLocal();
    if (openProjectId === id){ openProjectId = ""; showLobby(); }
    renderProjects();
    wsToast("حُذف المشروع «" + p.name + "» نهائيًا.");
  }
  function startMeetingFromProject(id){
    var p = getProject(id);
    if (!p){ wsToast("المشروع غير موجود."); return; }
    if (!window.FSM || !window.FSM.startProjectMeeting){ wsToast("الاجتماع غير جاهز بعد — أعد تحميل الصفحة وحاول مرة ثانية."); return; }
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
    currentTab = "files";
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
    $("wsProjDesc").textContent = p.description || "بدون وصف.";
    $("wsProjMeta").textContent = "أُنشئ: " + fmtDate(p.createdAt) + (p.createdBy ? " · بواسطة " + p.createdBy : "") + " · آخر نشاط: " + fmtDate(p.updatedAt || p.createdAt);
    var hex = (COLORS[p.color] || COLORS.gold).hex;
    var title = $("wsProjTitle");
    title.style.borderInlineStart = "5px solid " + hex;
    title.style.paddingInlineStart = "10px";
    document.querySelectorAll(".ws-tabs .tab-btn").forEach(function(b){
      b.classList.toggle("active", b.getAttribute("data-tab") === currentTab);
    });
    ["files", "tasks", "notes", "links"].forEach(function(t){
      var panel = $("wsTab-" + t);
      if (panel) panel.classList.toggle("hidden", t !== currentTab);
    });
    $("wsTabFilesCount").textContent = String((p.files || []).length);
    $("wsTabTasksCount").textContent = String((p.tasks || []).length);
    $("wsTabNotesCount").textContent = String((p.notes || []).length);
    $("wsTabLinksCount").textContent = String((p.links || []).length);
    renderProjectFiles();
    renderTasks();
    renderNotes();
    renderLinks();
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
    if (prog) prog.textContent = tasks.length ? (done + " من " + tasks.length + " مهام مكتملة") : "لا توجد مهام بعد";
    var shown = tasks.filter(function(t){
      if (!matchesQuery(t.title + " " + (t.details || "") + " " + (t.assignee || ""))) return false;
      if (taskFilter === "open") return t.status !== "done";
      if (taskFilter === "done") return t.status === "done";
      return true;
    });
    $("wsTasksEmpty").classList.toggle("hidden", shown.length > 0 || tasks.length > 0);
    shown.forEach(function(t){
      var row = el("div", "task-row" + (t.status === "done" ? " done" : ""));
      var main = el("div", "task-main");
      main.appendChild(el("b", "task-title", t.title));
      if (t.details) main.appendChild(el("span", "task-details", t.details));
      var meta = [];
      if (t.assignee) meta.push("المسؤول: " + t.assignee);
      if (t.due) meta.push("الاستحقاق: " + t.due);
      meta.push(fmtDate(t.createdAt));
      main.appendChild(el("span", "task-meta", meta.join(" · ")));
      row.appendChild(main);
      var sel = el("select", "task-status");
      sel.setAttribute("aria-label", "حالة المهمة");
      Object.keys(TASK_STATUS).forEach(function(k){
        var o = el("option", "", TASK_STATUS[k]); o.value = k; if (t.status === k) o.selected = true;
        sel.appendChild(o);
      });
      sel.addEventListener("change", function(){
        t.status = sel.value; touchProject(p); saveAll(); renderTasks(); renderProjects();
      });
      row.appendChild(sel);
      var del = el("button", "mini-btn danger-mini", "حذف"); del.type = "button";
      del.addEventListener("click", function(){
        if (!confirm("حذف المهمة «" + t.title + "»؟")) return;
        p.tasks = p.tasks.filter(function(x){ return x.id !== t.id; });
        touchProject(p); saveAll(); renderTasks(); renderProjects();
      });
      row.appendChild(del);
      list.appendChild(row);
    });
  }
  function renderNotes(){
    var p = getProject(openProjectId); if (!p) return;
    var list = $("wsNotesList"); if (!list) return;
    list.innerHTML = "";
    var notes = (p.notes || []).slice().sort(function(a, b){ return (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0); });
    var shown = notes.filter(function(n){ return matchesQuery(n.text + " " + (n.author || "")); });
    $("wsNotesEmpty").classList.toggle("hidden", shown.length > 0 || notes.length > 0);
    shown.forEach(function(n){
      var card = el("div", "note-card");
      if (editingNoteId === n.id){
        var ta = el("textarea", "note-edit"); ta.rows = 3; ta.value = n.text; ta.maxLength = 4000;
        card.appendChild(ta);
        var row = el("div", "row");
        var save = el("button", "pill-btn gold", "حفظ"); save.type = "button";
        save.addEventListener("click", function(){
          var v = ta.value.trim();
          if (v.length < 1){ wsToast("الملاحظة فارغة — اكتب شيئًا أو احذفها."); return; }
          n.text = v; n.updatedAt = Date.now(); editingNoteId = "";
          touchProject(p); saveAll(); renderNotes();
        });
        var cancel = el("button", "mini-btn", "إلغاء"); cancel.type = "button";
        cancel.addEventListener("click", function(){ editingNoteId = ""; renderNotes(); });
        row.appendChild(save); row.appendChild(cancel); card.appendChild(row);
      } else {
        card.appendChild(el("p", "note-text", n.text));
        card.appendChild(el("span", "note-meta", (n.author ? n.author + " · " : "") + fmtDate(n.updatedAt || n.createdAt)));
        var acts = el("div", "row");
        var editBtn = el("button", "mini-btn", "تعديل"); editBtn.type = "button";
        editBtn.addEventListener("click", function(){ editingNoteId = n.id; renderNotes(); });
        var del = el("button", "mini-btn danger-mini", "حذف"); del.type = "button";
        del.addEventListener("click", function(){
          if (!confirm("حذف هذه الملاحظة؟")) return;
          p.notes = p.notes.filter(function(x){ return x.id !== n.id; });
          touchProject(p); saveAll(); renderNotes(); renderProjects();
        });
        acts.appendChild(editBtn); acts.appendChild(del); card.appendChild(acts);
      }
      list.appendChild(card);
    });
  }
  function renderLinks(){
    var p = getProject(openProjectId); if (!p) return;
    var list = $("wsLinksList"); if (!list) return;
    list.innerHTML = "";
    var links = (p.links || []).slice().sort(function(a, b){ return (b.createdAt || 0) - (a.createdAt || 0); });
    var shown = links.filter(function(l){ return matchesQuery(l.title + " " + l.url); });
    $("wsLinksEmpty").classList.toggle("hidden", shown.length > 0 || links.length > 0);
    shown.forEach(function(l){
      if (!/^https?:\/\//i.test(String(l.url || "").trim())) return;
      var row = el("div", "link-row");
      var a = el("a", "link-a"); a.href = l.url; a.target = "_blank"; a.rel = "noopener";
      a.innerHTML = IC.link + " ";
      a.appendChild(document.createTextNode(l.title || l.url));
      row.appendChild(a);
      var open = el("a", "mini-btn", "فتح"); open.href = l.url; open.target = "_blank"; open.rel = "noopener";
      row.appendChild(open);
      var del = el("button", "mini-btn danger-mini", "حذف"); del.type = "button";
      del.addEventListener("click", function(){
        if (!confirm("حذف الرابط «" + (l.title || l.url) + "»؟")) return;
        p.links = p.links.filter(function(x){ return x.id !== l.id; });
        touchProject(p); saveAll(); renderLinks(); renderProjects();
      });
      row.appendChild(del);
      row.appendChild(el("span", "link-meta", fmtDate(l.createdAt)));
      list.appendChild(row);
    });
  }

  /* ---------- files ---------- */
  function fileExt(name){ return String(name || "").split(".").pop().toLowerCase(); }
  function validateFileClient(file, project){
    var ext = fileExt(file.name);
    if (ALLOWED_EXTS.indexOf(ext) === -1){
      return "نوع الملف غير مسموح: " + (ext || "بدون امتداد") + " — المسموح: صور، PDF، Word، Excel، PowerPoint، نص، ZIP. " + BLOCKED_HINT;
    }
    if (file.size > MAX_FILE_BYTES) return "الملف «" + file.name + "» أكبر من 10MB — الحد الأقصى 10MB لكل ملف.";
    if ((project.files || []).length >= MAX_FILES_PER_PROJECT) return "وصل المشروع للحد الأقصى: 20 ملفًا. احذف ملفًا قديمًا حتى تضيف جديدًا.";
    if (projectBytes(project) + file.size > MAX_PROJECT_BYTES) return "وصل المشروع للحد الأقصى: 50MB إجمالي. احذف ملفات قديمة حتى تضيف جديدًا.";
    return "";
  }
  function fileRow(f, project){
    var row = el("div", "file-row");
    if (isPreviewable(f.name) && /\.(jpg|jpeg|png|webp|gif)$/i.test(f.name)){
      var img = el("img", "file-thumb"); img.src = f.url; img.alt = f.name; img.loading = "lazy";
      img.addEventListener("click", function(){ window.open(f.url, "_blank", "noopener"); });
      row.appendChild(img);
    } else {
      var ic = el("span", "file-ic"); ic.innerHTML = fileIcon(f.name); row.appendChild(ic);
    }
    var main = el("div", "file-main");
    main.appendChild(el("b", "file-name", f.name));
    main.appendChild(el("span", "file-meta", fmtSize(f.size) + " · " + (f.uploader || "عضو الفريق") + " · " + fmtDate(f.createdAt)));
    row.appendChild(main);
    var acts = el("div", "file-actions");
    if (isPreviewable(f.name)){
      var prev = el("a", "mini-btn", "معاينة"); prev.href = f.url; prev.target = "_blank"; prev.rel = "noopener";
      acts.appendChild(prev);
    }
    var dl = el("a", "mini-btn", "تنزيل"); dl.href = f.url + (f.url.indexOf("?") === -1 ? "?download=1" : "&download=1");
    acts.appendChild(dl);
    var del = el("button", "mini-btn danger-mini", "حذف"); del.type = "button";
    del.addEventListener("click", function(){ deleteFile(f.id, project.id); });
    acts.appendChild(del);
    row.appendChild(acts);
    return row;
  }
  function renderProjectFiles(){
    var p = getProject(openProjectId); if (!p) return;
    var list = $("wsProjFilesList"); if (!list) return;
    list.innerHTML = "";
    var files = (p.files || []).slice().sort(function(a, b){ return (b.createdAt || 0) - (a.createdAt || 0); });
    var shown = files.filter(function(f){ return matchesQuery(f.name + " " + (f.uploader || "")); });
    $("wsProjFilesEmpty").classList.toggle("hidden", shown.length > 0 || files.length > 0);
    shown.forEach(function(f){ list.appendChild(fileRow(f, p)); });
    var note = $("wsProjFilesNote");
    if (note) note.textContent = "حد 10MB لكل ملف، 20 ملفًا و50MB لكل مشروع — المستخدم الآن: " + fmtSize(projectBytes(p)) + " / 50MB.";
  }
  function renderRoomFiles(){
    var list = $("roomFilesList"); if (!list) return;
    list.innerHTML = "";
    var p = getProject(currentRoomProjectId || GENERAL_ID);
    var files = p ? (p.files || []).slice().sort(function(a, b){ return (b.createdAt || 0) - (a.createdAt || 0); }) : [];
    $("roomFilesCount").textContent = String(files.length);
    var hint = $("roomFilesHint");
    if (hint) hint.style.display = files.length ? "none" : "";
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
        return fetch("/api/files", { method: "POST", body: fd }).then(function(r){
          return r.json().then(function(j){ return { r: r, j: j }; });
        }).then(function(out){
          if (!out.r.ok || !out.j || !out.j.ok || !out.j.file) throw new Error((out.j && out.j.error) || ("تعذر رفع «" + file.name + "» (خطأ " + out.r.status + ")."));
          var meta = out.j.file;
          if (!project.files.some(function(x){ return x.id === meta.id; })) project.files.push(meta);
          touchProject(project);
          okCount++;
          /* Broadcast to the room (if this file belongs to the live meeting's
             project) so everyone refreshes their panel + sees it in chat. */
          try {
            if (window.FSM && window.FSM.isInRoom && window.FSM.isInRoom() && window.FSM.getActiveProjectId() === project.id){
              window.FSM.roomSend({ type: "file-shared", file: meta, projectId: project.id });
              window.FSM.addSystemMsg("أرفق " + (meta.uploader || "مشارك") + " ملفًا: " + meta.name + " (" + fmtSize(meta.size) + ")");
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
      if (okCount) fsmToast("تم رفع " + okCount + " ملف" + (okCount > 1 ? "ات" : "") + " إلى مشروع «" + project.name + "».");
      errs.forEach(function(m){ wsToast(m); });
    });
  }
  function deleteFile(fileId, projectId){
    var project = getProject(projectId);
    if (!project) return;
    var f = (project.files || []).filter(function(x){ return x.id === fileId; })[0];
    if (!f) return;
    if (!confirm("حذف الملف «" + f.name + "» من المشروع؟")) return;
    fetch("/api/files/" + encodeURIComponent(fileId), { method: "DELETE" })
      .then(function(r){ if (!r.ok) throw new Error("HTTP " + r.status); setOnline(true); })
      .catch(function(){ setOnline(false); wsToast("تعذر حذف الملف من السيرفر — حُذف من هذا الجهاز فقط."); });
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
    wsToast("حُذف الملف «" + f.name + "».");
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
    var pl = $("projectsList"); if (pl) pl.innerHTML = "";
    var pv = $("projectView"); if (pv) pv.classList.add("hidden");
    var em = $("wsEmpty"); if (em) em.classList.add("hidden");
  }
  window.__fsmWorkspace = {
    enter: enterWorkspace,
    leave: leaveWorkspace,
    isEntered: function(){ return wsEntered; }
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
    if (!inp){ wsToast("متصفحك لا يدعم اختيار الملفات."); return; }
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
    wire("attachBtn", "click", function(){ pickFiles(currentRoomProjectId || GENERAL_ID); });
    wire("roomUploadBtn", "click", function(){ pickFiles(currentRoomProjectId || GENERAL_ID); });
    wire("wsProjUploadBtn", "click", function(){ pickFiles(openProjectId || GENERAL_ID); });
    wire("openProjectBtn", "click", function(){
      var pid = currentRoomProjectId;
      if (!pid) return;
      var _p = getProject(pid);
      var _pn = _p ? _p.name : "المشروع";
      if (!confirm("ستغادر الاجتماع وتفتح مشروع «" + _pn + "». الاجتماع يبقى يعمل لبقية الفريق، لكنك ستخرج منه. هل تريد المتابعة؟")) return;
      try { if (window.FSM) window.FSM.leaveRoom(); } catch (e) {}
      openProject(pid);
    });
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
      if (title.length < 2){ wsToast("اكتب عنوان المهمة (حرفان على الأقل)."); return; }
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
      if (text.length < 1){ wsToast("اكتب الملاحظة أولًا."); return; }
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
        wsToast("الرابط غير صحيح — يجب أن يبدأ بـ http:// أو https://");
        var u = $("wsLinkUrl"); if (u) { u.style.borderColor = "var(--danger)"; setTimeout(function(){ u.style.borderColor = ""; }, 1600); }
        return;
      }
      p.links.push({ id: uid("lnk_"), title: title || url, url: url, createdAt: Date.now() });
      touchProject(p); saveAll();
      $("wsLinkTitle").value = ""; $("wsLinkUrl").value = "";
      renderLinks(); renderProjects();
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
