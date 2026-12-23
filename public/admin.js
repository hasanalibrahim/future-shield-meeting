/* FS-ADMIN 2026-12-20: Projects meeting history + Settings + saved
   accounts/team + Manager roles. Isolated module: it never touches the
   office lobby; it adds a Settings entry, two project tabs (Meetings /
   Members) and a settings panel. Accounts are SAVED PROFILES (name/email/
   role) recognised on return — not password login, and the UI says so. */
(function(){
  "use strict";
  function $(id){ return document.getElementById(id); }
  function en(){ return document.documentElement.lang === "en"; }
  function L(ar, e){ return en() ? e : ar; }
  function esc(s){ return String(s == null ? "" : s).replace(/[&<>"']/g, function(c){ return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]; }); }
  function uid(p){ return p + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function fmt(ts){ try { return new Date(ts).toLocaleString(en() ? "en-US" : "ar-IQ", { dateStyle: "medium", timeStyle: "short" }); } catch(e){ return new Date(ts).toLocaleString(); } }
  function toast(t){ try { if (window.FSM && FSM.showToast) FSM.showToast(t); } catch(e){} }
  function ws(){ return window.__fsmWorkspace || null; }
  function data(){ var w = ws(); return (w && w.getData) ? w.getData() : { projects: [], accounts: [] }; }
  function save(){ var w = ws(); if (w && w.saveAll) w.saveAll(); }
  function identity(){
    try { var s = JSON.parse(localStorage.getItem("tfs-identity") || "null"); if (s && s.name) return s; } catch(e){}
    return { name: "", email: "" };
  }
  function settings(){
    var d = { joinMuted: true, joinCamOff: true, micId: "", camId: "", spkId: "" };
    try { var s = JSON.parse(localStorage.getItem("tfs-settings") || "null"); if (s) Object.keys(d).forEach(function(k){ if (s[k] !== undefined) d[k] = s[k]; }); } catch(e){}
    return d;
  }
  function saveSettings(s){ try { localStorage.setItem("tfs-settings", JSON.stringify(s)); } catch(e){} }
  var COLORS = ["#c9a227", "#2e7d5b", "#3366cc", "#8e44ad", "#c0392b", "#148f8a"];
  function myAccount(){
    var idn = identity(); if (!idn.email) return null;
    var accts = data().accounts || [];
    for (var i = 0; i < accts.length; i++) if ((accts[i].email || "").toLowerCase() === idn.email.toLowerCase()) return accts[i];
    return null;
  }
  function myRole(){ var au = window.__fsmAuthUser; if (au) return au.role || "member";
    var a = myAccount(); return a ? (a.role || "member") : "member"; }
  function isManager(){ var r = myRole(); return r === "owner" || r === "manager"; }
  /* FS-REC-PRIVACY: recordings only for owner/system manager, project
     manager, or the responsible recorder. Member sees the meeting only. */
  function canSeeRecording(p, m){
    if (isManager()) return true;
    var em = (identity().email || "").toLowerCase(); if (!em) return false;
    if (p && (p.members || []).some(function(x){ return (x.email || "").toLowerCase() === em && (x.role === "owner" || x.role === "manager"); })) return true;
    var r = m && m.recording;
    return !!(r && ((r.byEmail || "").toLowerCase() === em || (r.by && r.by === identity().name)));
  }
  function recUrl(u){ var em = identity().email || ""; return u + (u.indexOf("?") === -1 ? "?" : "&") + "as=" + encodeURIComponent(em); }
  function roleLabel(r){ return r === "owner" ? L("المالك", "Owner") : r === "manager" ? L("مدير", "Manager") : L("عضو", "Member"); }

  /* ---------- saved account: upsert on entry, first account = owner ---------- */
  var upsertedFor = "";
  function upsertAccount(){
    if (window.__fsmAuthUser) return; /* FS-AUTH: server syncs account+role */
    var idn = identity(); if (!idn.name || !idn.email) return;
    if (upsertedFor === idn.email.toLowerCase()) return;
    var d = data(); if (!Array.isArray(d.accounts)) d.accounts = [];
    var a = myAccount();
    if (!a){
      var hasOwner = d.accounts.some(function(x){ return x.role === "owner"; });
      a = { id: uid("acc_"), name: idn.name, email: idn.email, role: hasOwner ? "member" : "owner",
            color: COLORS[d.accounts.length % COLORS.length], createdAt: Date.now(), lastSeenAt: Date.now() };
      d.accounts.push(a);
    } else { a.name = idn.name; a.lastSeenAt = Date.now(); if (!a.color) a.color = COLORS[0]; }
    upsertedFor = idn.email.toLowerCase();
    try { localStorage.setItem("tfs-account", JSON.stringify({ email: a.email, role: a.role, color: a.color })); } catch(e){}
    save();
  }

  /* ---------- meeting history capture ---------- */
  var live = null; /* {id, projectId, roomCode, startedAt, attendees:{}, chat:[]} */
  function captureTick(){
    var inMeeting = document.body.getAttribute("data-screen") === "meeting";
    if (inMeeting && window.FSM && FSM.getRoomCode && FSM.getRoomCode()){
      var pid = (FSM.getActiveProjectId && FSM.getActiveProjectId()) || "";
      if (!live || live.roomCode !== FSM.getRoomCode()){
        live = { id: uid("mtg_"), projectId: pid, roomCode: FSM.getRoomCode(), startedAt: Date.now(),
                 attendees: {}, chat: [] };
        var me = identity(); if (me.name) live.attendees[me.name] = 1;
      }
      if (pid) live.projectId = pid;
      try { (FSM.getPeers ? FSM.getPeers() : []).forEach(function(n){ if (n) live.attendees[n] = 1; }); } catch(e){}
      try { if (FSM.getChat) live.chat = FSM.getChat(); } catch(e){}
    } else if (live){
      if (recorder) stopRecording();
      finishMeeting();
    }
  }
  function finishMeeting(){
    var m = live; live = null;
    if (!m || !m.projectId) return;
    var w = ws(); var p = w && w.getProject ? w.getProject(m.projectId) : null;
    if (!p) return;
    if (!Array.isArray(p.meetings)) p.meetings = [];
    var files = (p.files || []).filter(function(f){ return (f.createdAt || 0) >= m.startedAt - 60000; })
      .map(function(f){ return { id: f.id, name: f.name, uploader: f.uploader || "" }; });
    var entry = { id: m.id, roomCode: m.roomCode, startedAt: m.startedAt, endedAt: Date.now(),
      attendees: Object.keys(m.attendees), chat: m.chat.slice(-200), files: files, decisions: "",
      recording: pendingRecording || null };
    pendingRecording = null;
    var ix = -1;
    p.meetings.forEach(function(x, i){ if (x.id === entry.id) ix = i; });
    if (ix >= 0) p.meetings[ix] = entry; else p.meetings.unshift(entry);
    p.updatedAt = Date.now();
    save();
    toast(L("حُفظ الاجتماع في سجل المشروع «" + p.name + "».", "Meeting saved in project “" + p.name + "” history."));
    renderMeetings(); renderMembers();
  }

  /* ---------- project tabs: Meetings + Members ---------- */
  function openProject(){ var w = ws(); var id = w && w.getOpenProjectId ? w.getOpenProjectId() : ""; return id && w.getProject ? w.getProject(id) : null; }
  function canStart(p){
    if (!p || isManager()) return true;
    var perm = p.permissions || {};
    return perm.canStart !== false;
  }
  function renderMeetings(){
    var box = $("wsMeetingsList"); if (!box) return;
    var p = openProject(); if (!p) { box.innerHTML = ""; return; }
    var ms = p.meetings || [];
    var cnt = $("wsTabMeetingsCount"); if (cnt) cnt.textContent = ms.length;
    if (!ms.length){
      box.innerHTML = '<p class="hint">' + esc(L("لا اجتماعات محفوظة بعد — ابدأ اجتماعًا من هذا المشروع وسيُحفظ هنا بالتاريخ والحاضرين والمحادثة والملفات.", "No saved meetings yet — start a meeting from this project and it will be saved here with date, attendees, chat and files.")) + "</p>";
      return;
    }
    box.innerHTML = ms.map(function(m){
      var chat = (m.chat || []).map(function(c){ return '<div class="adm-chat"><b>' + esc(c.name) + "</b> " + esc(c.text) + "</div>"; }).join("");
      var files = (m.files || []).filter(function(f){ return canSeeRecording(p, m) || !/^recording-/i.test(f.name || ""); })
        .map(function(f){ return '<span class="pc-chip">' + esc(f.name) + "</span>"; }).join(" ");
      return '<article class="adm-meeting" data-mid="' + esc(m.id) + '">' +
        '<div class="adm-meeting-head"><b>' + esc(fmt(m.startedAt)) + '</b><span class="pc-chip" dir="ltr">' + esc(m.roomCode) + "</span>" +
        '<button class="mini-btn adm-join" type="button" data-code="' + esc(m.roomCode) + '">' + esc(L("انضم لهذه الغرفة", "Join this room")) + "</button></div>" +
        '<p class="pc-meta">' + esc(L("الحاضرون: ", "Attendees: ")) + esc((m.attendees || []).join("، ") || "—") + "</p>" +
        (m.recording && m.recording.url && canSeeRecording(p, m) ? '<div class="adm-recording"><video controls preload="metadata" style="width:100%;max-height:320px;border-radius:12px" src="' + esc(recUrl(m.recording.url)) + '"></video>' +
          '<p class="pc-meta">🎥 ' + esc(m.recording.name || "") + " · " + Math.round((m.recording.size || 0) / 1024 / 1024 * 10) / 10 + " MB · " +
          Math.floor((m.recording.durationSec || 0) / 60) + ":" + ("0" + ((m.recording.durationSec || 0) % 60)).slice(-2) + " · " + esc(m.recording.by || "") +
          ' <a class="mini-btn" href="' + esc(recUrl(m.recording.url)) + '&download=1" download>' + esc(L("تنزيل التسجيل", "Download recording")) + "</a></p></div>" : "") +
        (files ? '<p>' + files + "</p>" : "") +
        (chat ? '<details><summary>' + esc(L("محادثة الاجتماع", "Meeting chat")) + " (" + (m.chat || []).length + ")</summary>" + chat + "</details>" : "") +
        '<label class="adm-dec-label">' + esc(L("القرارات والملاحظات", "Decisions & notes")) +
        '<textarea class="adm-dec" rows="2" maxlength="2000" placeholder="' + esc(L("اكتب قرارات هذا الاجتماع…", "Write this meeting's decisions…")) + '">' + esc(m.decisions || "") + "</textarea></label>" +
        '<button class="mini-btn adm-dec-save" type="button">' + esc(L("حفظ القرارات", "Save decisions")) + "</button></article>";
    }).join("");
    box.querySelectorAll(".adm-join").forEach(function(b){
      b.addEventListener("click", function(){
        var idn = identity();
        if (window.FSM && FSM.enterRoom) FSM.enterRoom(idn.name, idn.email, b.getAttribute("data-code"),
          { projectId: p.id, returnTo: "project", returnProjectId: p.id });
      });
    });
    box.querySelectorAll(".adm-meeting").forEach(function(card){
      var btn = card.querySelector(".adm-dec-save");
      if (btn) btn.addEventListener("click", function(){
        var m = (p.meetings || []).filter(function(x){ return x.id === card.getAttribute("data-mid"); })[0];
        if (!m) return;
        m.decisions = card.querySelector(".adm-dec").value.trim();
        p.updatedAt = Date.now(); save();
        toast(L("حُفظت القرارات في سجل الاجتماع.", "Decisions saved in the meeting record."));
      });
    });
  }
  function renderMembers(){
    var box = $("wsMembersList"); if (!box) return;
    var p = openProject(); if (!p) { box.innerHTML = ""; return; }
    if (!Array.isArray(p.members)) p.members = [];
    var cnt = $("wsTabMembersCount"); if (cnt) cnt.textContent = p.members.length;
    var _em = String(identity().email || "").toLowerCase();
    var mgr = isManager() || (p.members || []).some(function(m){
      return String(m.email || "").toLowerCase() === _em && (m.role === "owner" || m.role === "manager"); });
    var perm = p.permissions || {};
    var rows = p.members.map(function(m, i){
      return '<div class="adm-member"><span class="avatar" style="background:' + esc(m.color || COLORS[0]) + '">' + esc((m.name || "?").charAt(0)) + "</span>" +
        "<span class=\"adm-member-main\"><b>" + esc(m.name) + "</b><small>" + esc(m.email || "") + " · " + esc(roleLabel(m.role)) + "</small></span>" +
        (mgr ? '<select class="adm-role" data-i="' + i + '">' +
          ["owner", "manager", "member"].map(function(r){ return '<option value="' + r + '"' + (m.role === r ? " selected" : "") + ">" + esc(roleLabel(r)) + "</option>"; }).join("") +
          '</select><button class="mini-btn danger-mini adm-remove" type="button" data-i="' + i + '">' + esc(L("إزالة", "Remove")) + "</button>" : "") +
        "</div>";
    }).join("");
    box.innerHTML =
      (rows || '<p class="hint">' + esc(L("لا أعضاء بعد في هذا المشروع.", "No members in this project yet.")) + "</p>") +
      (mgr ?
        '<form class="ws-add-form" id="admAddMemberForm"><input id="admMemberName" maxlength="60" placeholder="' + esc(L("اسم العضو *", "Member name *")) + '">' +
        '<input id="admMemberEmail" type="email" maxlength="120" placeholder="' + esc(L("البريد الإلكتروني", "Email")) + '">' +
        '<select id="admMemberRole"><option value="member">' + esc(roleLabel("member")) + '</option><option value="manager">' + esc(roleLabel("manager")) + '</option><option value="owner">' + esc(roleLabel("owner")) + "</option></select>" +
        '<button class="pill-btn gold" type="submit">' + esc(L("أضف عضوًا", "Add member")) + "</button></form>" +
        '<div class="adm-perms"><b>' + esc(L("صلاحيات الأعضاء في هذا المشروع", "Member permissions in this project")) + "</b>" +
        [["canStart", L("بدء اجتماع", "Start a meeting")], ["canShare", L("مشاركة الشاشة", "Share screen")], ["canManage", L("إدارة المشروع", "Manage project")]].map(function(x){
          return '<label class="adm-check"><input type="checkbox" class="adm-perm" data-k="' + x[0] + '"' + (perm[x[0]] !== false ? " checked" : "") + "> " + esc(x[1]) + "</label>";
        }).join("") + "</div>"
      : '<p class="hint">' + esc(L("إدارة الأعضاء والصلاحيات للمالك والمدير فقط. دورك: ", "Members & permissions are managed by owner/manager only. Your role: ")) + esc(roleLabel(myRole())) + "</p>");
    var form = $("admAddMemberForm");
    if (form) form.addEventListener("submit", function(ev){
      ev.preventDefault();
      var name = $("admMemberName").value.trim(); if (name.length < 2) return;
      p.members.push({ id: uid("mem_"), name: name, email: $("admMemberEmail").value.trim(),
        role: $("admMemberRole").value, color: COLORS[p.members.length % COLORS.length] });
      p.updatedAt = Date.now(); save(); renderMembers();
    });
    box.querySelectorAll(".adm-remove").forEach(function(b){
      b.addEventListener("click", function(){ p.members.splice(Number(b.getAttribute("data-i")), 1); p.updatedAt = Date.now(); save(); renderMembers(); });
    });
    box.querySelectorAll(".adm-role").forEach(function(sel){
      sel.addEventListener("change", function(){ p.members[Number(sel.getAttribute("data-i"))].role = sel.value; p.updatedAt = Date.now(); save(); renderMembers(); });
    });
    box.querySelectorAll(".adm-perm").forEach(function(cb){
      cb.addEventListener("change", function(){
        if (!p.permissions) p.permissions = {};
        p.permissions[cb.getAttribute("data-k")] = cb.checked;
        p.updatedAt = Date.now(); save();
        toast(L("حُفظت الصلاحيات.", "Permissions saved."));
      });
    });
  }

  /* ---------- Settings panel ---------- */
  var testStream = null;
  function stopTest(){ if (testStream){ testStream.getTracks().forEach(function(t){ t.stop(); }); testStream = null; } }
  function buildSettings(){
    if ($("fsmSettingsModal")) return;
    var m = document.createElement("div");
    m.id = "fsmSettingsModal"; m.className = "adm-modal hidden"; m.setAttribute("role", "dialog");
    m.innerHTML = '<div class="adm-card"><div class="adm-head"><h2 id="admTitle"></h2>' +
      '<button class="mini-btn" id="admClose" type="button">✕</button></div><div id="admBody"></div></div>';
    document.body.appendChild(m);
    $("admClose").addEventListener("click", function(){ stopTest(); m.classList.add("hidden"); });
    m.addEventListener("click", function(e){ if (e.target === m){ stopTest(); m.classList.add("hidden"); } });
  }
  function deviceOptions(kind, selId){
    var sel = $(selId); if (!sel || !navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
    navigator.mediaDevices.enumerateDevices().then(function(devs){
      var cur = settings()[kind === "audioinput" ? "micId" : kind === "videoinput" ? "camId" : "spkId"];
      sel.innerHTML = '<option value="">' + esc(L("الافتراضي", "Default")) + "</option>" +
        devs.filter(function(d){ return d.kind === kind; }).map(function(d, i){
          return '<option value="' + esc(d.deviceId) + '"' + (d.deviceId === cur ? " selected" : "") + ">" +
            esc(d.label || (kind + " " + (i + 1))) + "</option>";
        }).join("");
    }).catch(function(){});
  }
  function openSettings(){
    buildSettings(); upsertAccount();
    var idn = identity(), a = myAccount(), s = settings();
    var bell = true, mirror = true;
    try { bell = localStorage.getItem("tfs-sounds") !== "off"; mirror = localStorage.getItem("tfs-mirror-self") !== "0"; } catch(e){}
    $("admTitle").textContent = L("الإعدادات", "Settings");
    var accts = data().accounts || [];
    $("admBody").innerHTML =
      '<section class="adm-sec"><h3>' + esc(L("حسابي المحفوظ", "My saved account")) + "</h3>" +
      '<div class="adm-member"><span class="avatar" style="background:' + esc((a && a.color) || COLORS[0]) + '">' + esc((idn.name || "?").charAt(0)) + "</span>" +
      '<span class="adm-member-main"><b>' + esc(idn.name || "—") + "</b><small>" + esc(idn.email || "") + " · " + esc(roleLabel(myRole())) + "</small></span></div>" +
      '<div class="field"><label>' + esc(L("الاسم", "Name")) + '</label><input id="admName" maxlength="60" value="' + esc(idn.name) + '"></div>' +
      '<div class="field"><label>' + esc(L("البريد الإلكتروني", "Email")) + '</label><input id="admEmail" type="email" maxlength="120" value="' + esc(idn.email) + '"></div>' +
      '<div class="field"><label>' + esc(L("لون الصورة", "Avatar colour")) + '</label><div class="row">' +
        COLORS.map(function(c){ return '<button type="button" class="adm-color" data-c="' + c + '" style="background:' + c + '" aria-label="' + c + '"></button>'; }).join("") + "</div></div>" +
      '<button class="pill-btn gold" id="admSaveProfile" type="button">' + esc(L("حفظ الحساب", "Save account")) + "</button>" +
      '<p class="hint">' + esc(L("حسابك محفوظ ونتعرف عليك عند الرجوع. هذا ملف محفوظ وليس تسجيل دخول بكلمة مرور — لا تشارك جهازك إن أردت الخصوصية.", "Your account is saved and recognised on return. This is a saved profile, not password login — keep your device private for privacy.")) + "</p></section>" +
      '<section class="adm-sec"><h3>' + esc(L("عام", "General")) + "</h3>" +
      '<div class="row"><button class="mini-btn" id="admLang" type="button">' + esc(L("اللغة: العربية — بدّل إلى English", "Language: English — switch to العربية")) + "</button>" +
      '<button class="mini-btn" id="admTheme" type="button">' + esc(L("بدّل المظهر فاتح/داكن", "Toggle light/dark theme")) + "</button></div>" +
      '<label class="adm-check"><input type="checkbox" id="admMirror"' + (mirror ? " checked" : "") + "> " + esc(L("مرآة صورتي (أرى نفسي كالمرآة)", "Mirror my self-view")) + "</label>" +
      '<label class="adm-check"><input type="checkbox" id="admBell"' + (bell ? " checked" : "") + "> " + esc(L("جرس وتنبيهات الدخول والخروج", "Join/leave bell & notifications")) + "</label>" +
      '<label class="adm-check"><input type="checkbox" id="admJoinMuted"' + (s.joinMuted ? " checked" : "") + "> " + esc(L("ادخل الاجتماع والمايك مكتوم", "Join meetings muted")) + "</label>" +
      '<label class="adm-check"><input type="checkbox" id="admJoinCamOff"' + (s.joinCamOff ? " checked" : "") + "> " + esc(L("ادخل الاجتماع والكاميرا مغلقة", "Join meetings with camera off")) + "</label></section>" +
      '<section class="adm-sec"><h3>' + esc(L("الأجهزة", "Devices")) + "</h3>" +
      '<div class="field"><label>' + esc(L("المايك", "Microphone")) + '</label><select id="admMicSel"></select></div>' +
      '<div class="field"><label>' + esc(L("الكاميرا", "Camera")) + '</label><select id="admCamSel"></select></div>' +
      '<div class="field"><label>' + esc(L("السماعة", "Speaker")) + '</label><select id="admSpkSel"></select></div>' +
      '<div class="row"><button class="mini-btn" id="admTestDevices" type="button">' + esc(L("اختبر المايك والكاميرا", "Test mic & camera")) + "</button>" +
      '<button class="mini-btn" id="admTestSpeaker" type="button">' + esc(L("اختبر السماعة", "Test speaker")) + "</button></div>" +
      '<video id="admTestVideo" autoplay playsinline muted style="width:100%;max-height:220px;border-radius:12px;display:none"></video>' +
      '<div class="adm-level"><div id="admLevelBar"></div></div><p class="hint" id="admDeviceHint"></p></section>' +
      '<section class="adm-sec"><h3>' + esc(L("الفريق والمدير", "Team & manager")) + "</h3>" +
      (accts.length ? accts.map(function(x, i){
        return '<div class="adm-member"><span class="avatar" style="background:' + esc(x.color || COLORS[0]) + '">' + esc((x.name || "?").charAt(0)) + "</span>" +
          '<span class="adm-member-main"><b>' + esc(x.name) + "</b><small>" + esc(x.email || "") + " · " + esc(roleLabel(x.role)) + "</small></span>" +
          (isManager() ? '<select class="adm-acct-role" data-i="' + i + '">' +
            ["owner", "manager", "member"].map(function(r){ return '<option value="' + r + '"' + (x.role === r ? " selected" : "") + ">" + esc(roleLabel(r)) + "</option>"; }).join("") +
            '</select><button class="mini-btn danger-mini adm-acct-remove" type="button" data-i="' + i + '">' + esc(L("إزالة", "Remove")) + "</button>" : "") + "</div>";
      }).join("") : '<p class="hint">' + esc(L("لا حسابات محفوظة بعد.", "No saved accounts yet.")) + "</p>") +
      '<p class="hint">' + esc(L("الأعضاء والصلاحيات لكل مشروع من تبويب «الأعضاء» داخل المشروع.", "Per-project members & permissions live in the Members tab inside each project.")) + "</p></section>";
    $("fsmSettingsModal").classList.remove("hidden");
    deviceOptions("audioinput", "admMicSel"); deviceOptions("videoinput", "admCamSel"); deviceOptions("audiooutput", "admSpkSel");
    document.querySelectorAll(".adm-color").forEach(function(b){
      b.addEventListener("click", function(){ var ac = myAccount(); if (ac){ ac.color = b.getAttribute("data-c"); save(); openSettings(); } });
    });
    $("admSaveProfile").addEventListener("click", function(){
      var name = $("admName").value.trim(), email = $("admEmail").value.trim();
      if (name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){ toast(L("اكتب اسمًا وبريدًا صحيحًا.", "Enter a valid name and email.")); return; }
      var prev = identity();
      try { localStorage.setItem("tfs-identity", JSON.stringify({ name: name, email: email, room: prev.room || "" })); } catch(e){}
      var ac = myAccount(); if (ac){ ac.name = name; ac.email = email; }
      upsertedFor = ""; upsertAccount(); save();
      var un = $("dashUserName"); if (un) un.textContent = name;
      toast(L("حُفظ حسابك.", "Account saved."));
    });
    $("admLang").addEventListener("click", function(){
      var t = document.querySelector(".lang-toggle"); if (t) t.click();
      setTimeout(openSettings, 80);
    });
    $("admTheme").addEventListener("click", function(){
      var t = document.querySelector(".theme-toggle"); if (t) t.click();
    });
    $("admMirror").addEventListener("change", function(e){
      try { localStorage.setItem("tfs-mirror-self", e.target.checked ? "1" : "0"); } catch(err){}
      document.body.classList.toggle("mirror-self", e.target.checked);
      var mb = $("mirrorBtn"); if (mb) mb.setAttribute("aria-pressed", e.target.checked ? "true" : "false");
    });
    $("admBell").addEventListener("change", function(e){
      try { localStorage.setItem("tfs-sounds", e.target.checked ? "on" : "off"); } catch(err){}
      var bb = $("bellBtn"); if (bb && ((bb.getAttribute("aria-pressed") === "true") !== e.target.checked)) bb.click();
    });
    [["admJoinMuted", "joinMuted"], ["admJoinCamOff", "joinCamOff"]].forEach(function(pair){
      $(pair[0]).addEventListener("change", function(e){ var st = settings(); st[pair[1]] = e.target.checked; saveSettings(st); });
    });
    [["admMicSel", "micId"], ["admCamSel", "camId"], ["admSpkSel", "spkId"]].forEach(function(pair){
      $(pair[0]).addEventListener("change", function(e){ var st = settings(); st[pair[1]] = e.target.value; saveSettings(st); });
    });
    $("admTestSpeaker").addEventListener("click", function(){
      try {
        var ctx = new (window.AudioContext || window.webkitAudioContext)();
        var o = ctx.createOscillator(), g = ctx.createGain();
        o.frequency.value = 880; g.gain.value = 0.08; o.connect(g); g.connect(ctx.destination);
        o.start(); o.stop(ctx.currentTime + 0.35);
        $("admDeviceHint").textContent = L("إذا سمعت النغمة، السماعة تعمل.", "If you heard the tone, your speaker works.");
      } catch(e){ $("admDeviceHint").textContent = L("تعذر اختبار السماعة في هذا المتصفح.", "Speaker test unavailable in this browser."); }
    });
    $("admTestDevices").addEventListener("click", function(){
      stopTest();
      var st = settings();
      var cons = { audio: st.micId ? { deviceId: { exact: st.micId } } : true,
                   video: st.camId ? { deviceId: { exact: st.camId } } : true };
      navigator.mediaDevices.getUserMedia(cons).then(function(stream){
        testStream = stream;
        var v = $("admTestVideo"); v.srcObject = stream; v.style.display = "block";
        $("admDeviceHint").textContent = L("الكاميرا والمايك يعملان — الشريط يتحرك مع صوتك. أغلق الإعدادات لإيقاف الاختبار.", "Camera & mic work — the bar moves with your voice. Close Settings to stop the test.");
        try {
          var ctx = new (window.AudioContext || window.webkitAudioContext)();
          var an = ctx.createAnalyser(); ctx.createMediaStreamSource(stream).connect(an);
          var buf = new Uint8Array(an.frequencyBinCount);
          (function loop(){
            if (!testStream) return;
            an.getByteFrequencyData(buf);
            var avg = buf.reduce(function(a, b){ return a + b; }, 0) / buf.length;
            var bar = $("admLevelBar"); if (bar) bar.style.width = Math.min(100, avg * 2) + "%";
            requestAnimationFrame(loop);
          })();
        } catch(e){}
        deviceOptions("audioinput", "admMicSel"); deviceOptions("videoinput", "admCamSel"); deviceOptions("audiooutput", "admSpkSel");
      }).catch(function(){
        $("admDeviceHint").textContent = L("لم يُسمح بالمايك/الكاميرا — اسمح بهما من أيقونة القفل في المتصفح ثم حاول ثانية.", "Mic/camera not allowed — allow them from the browser lock icon and retry.");
      });
    });
    document.querySelectorAll(".adm-acct-role").forEach(function(sel){
      sel.addEventListener("change", function(){
        data().accounts[Number(sel.getAttribute("data-i"))].role = sel.value; save(); openSettings();
      });
    });
    document.querySelectorAll(".adm-acct-remove").forEach(function(b){
      b.addEventListener("click", function(){
        data().accounts.splice(Number(b.getAttribute("data-i")), 1); save(); openSettings();
      });
    });
  }

  /* ---------- entry points + gates ---------- */
  function injectEntries(){
    var links = document.querySelector(".app-nav-links");
    if (links && !$("dashSettingsBtn")){
      var b = document.createElement("button");
      b.className = "app-nav-btn"; b.id = "dashSettingsBtn"; b.type = "button";
      b.textContent = L("الإعدادات", "Settings");
      b.addEventListener("click", openSettings);
      links.appendChild(b);
    }
    var userBox = document.querySelector(".app-nav-user");
    if (userBox && !$("dashProfileBtn")){
      var p = document.createElement("button");
      p.className = "mini-btn"; p.id = "dashProfileBtn"; p.type = "button";
      p.textContent = L("حسابي", "My account");
      p.addEventListener("click", openSettings);
      userBox.insertBefore(p, userBox.firstChild);
    }
    /* More menu inside the meeting */
    var rb = $("recordBtn");
    if (rb && !rb.__admWired){ rb.__admWired = 1; rb.addEventListener("click", startRecording); }
    var mgb = $("managerBtn");
    if (mgb && !mgb.__admWired){ mgb.__admWired = 1; mgb.addEventListener("click", openSettings); }
    var more = $("moreMenu") || document.querySelector(".more-menu") || $("morePanel");
    if (more && !$("moreSettingsBtn")){
      var mb = document.createElement("button");
      mb.className = "mini-btn"; mb.id = "moreSettingsBtn"; mb.type = "button";
      mb.textContent = L("الإعدادات", "Settings");
      mb.addEventListener("click", openSettings);
      more.appendChild(mb);
    }
  }
  var lastOpenId = "__none__";
  function tick(){
    injectEntries();
    var screen = document.body.getAttribute("data-screen");
    if (screen === "dashboard" || screen === "project") upsertAccount();
    captureTick();
    var p = openProject();
    var oid = p ? p.id : "";
    if (oid !== lastOpenId){ lastOpenId = oid; if (oid){ renderMeetings(); renderMembers(); } }
  }
  document.addEventListener("click", function(e){
    /* permission gates (client-side, honest): member cannot start/share
       when the project manager turned it off */
    var startBtn = e.target.closest && e.target.closest("#wsProjStartBtn");
    if (startBtn){
      var p = openProject();
      if (p && !canStart(p)){
        e.preventDefault(); e.stopPropagation();
        toast(L("مدير المشروع أوقف بدء الاجتماعات للأعضاء في هذا المشروع.", "The project manager disabled starting meetings for members in this project."));
      }
    }
    var shareBtn = e.target.closest && e.target.closest("#shareBtn");
    if (shareBtn && window.FSM && FSM.getActiveProjectId && FSM.getActiveProjectId() && !isManager()){
      var w = ws(); var pr = w && w.getProject ? w.getProject(FSM.getActiveProjectId()) : null;
      if (pr && pr.permissions && pr.permissions.canShare === false){
        e.preventDefault(); e.stopPropagation();
        toast(L("مدير المشروع أوقف مشاركة الشاشة للأعضاء في هذا المشروع.", "The project manager disabled screen sharing for members in this project."));
      }
    }
  }, true);
  window.addEventListener("fsm-lang", function(){
    var b = $("dashSettingsBtn"); if (b) b.textContent = L("الإعدادات", "Settings");
    var p = $("dashProfileBtn"); if (p) p.textContent = L("حسابي", "My account");
    renderMeetings(); renderMembers();
  });

  /* ---------- recording (manager/host) ---------- */
  var recorder = null, recChunks = [], recStartedAt = 0, recTimer = null, recDraw = null, pendingRecording = null;
  function recIndicator(on, by){
    var el = $("fsmRecIndicator");
    if (!el){
      el = document.createElement("div"); el.id = "fsmRecIndicator"; el.className = "adm-rec-ind hidden";
      document.body.appendChild(el);
    }
    el.innerHTML = '<span class="adm-rec-dot"></span> ' + esc(L("جارٍ التسجيل", "Recording")) +
      (by ? " — " + esc(by) : "") + ' <span id="fsmRecTime"></span>';
    el.classList.toggle("hidden", !on);
  }
  function canRecord(){
    return isManager() || (window.FSM && FSM.isHost && FSM.isHost());
  }
  function pickVideo(){
    var ids = ["remoteVideo", "shareVideo", "presenterShareVideo", "camVideo", "presenterCamVideo"];
    for (var i = 0; i < ids.length; i++){
      var v = $(ids[i]);
      if (v && v.videoWidth > 0 && v.readyState >= 2) return v;
    }
    return null;
  }
  function startRecording(){
    if (recorder) { stopRecording(); return; }
    if (!canRecord()){
      toast(L("التسجيل للمدير أو مضيف الاجتماع فقط.", "Recording is for the manager or meeting host only."));
      return;
    }
    if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream){
      toast(L("متصفحك لا يدعم التسجيل — جرّب Chrome أو Edge على الكمبيوتر.", "Your browser does not support recording — try Chrome or Edge on desktop."));
      return;
    }
    if (!confirm(L("سيبدأ تسجيل الاجتماع (الشاشة والصوت) وسيظهر مؤشر أحمر لكل الحاضرين ويُحفظ التسجيل داخل المشروع. متابعة؟",
                   "Recording will start (screen + audio), a red indicator will show to everyone, and it will save inside the project. Continue?"))) return;
    var canvas = document.createElement("canvas"); canvas.width = 1280; canvas.height = 720;
    var ctx = canvas.getContext("2d");
    function draw(){
      ctx.fillStyle = "#0d1524"; ctx.fillRect(0, 0, 1280, 720);
      var main = pickVideo();
      if (main){
        var scale = Math.min(1280 / main.videoWidth, 720 / main.videoHeight);
        var w = main.videoWidth * scale, h = main.videoHeight * scale;
        try { ctx.drawImage(main, (1280 - w) / 2, (720 - h) / 2, w, h); } catch(e){}
      } else {
        ctx.fillStyle = "#c9a227"; ctx.font = "bold 44px sans-serif"; ctx.textAlign = "center";
        ctx.fillText("The Future Shield — " + L("لوبي مكتب الشركة", "Company office lobby"), 640, 360);
      }
      var cam = $("camVideo");
      if (cam && cam !== main && cam.videoWidth > 0){
        try { ctx.drawImage(cam, 1280 - 330, 720 - 200, 320, 180); } catch(e){}
      }
      ctx.fillStyle = "#e5484d"; ctx.beginPath(); ctx.arc(36, 36, 12, 0, 7); ctx.fill();
      ctx.fillStyle = "#fff"; ctx.font = "bold 24px sans-serif"; ctx.textAlign = "left";
      ctx.fillText("REC " + new Date().toLocaleTimeString(), 58, 45);
      recDraw = requestAnimationFrame(draw);
    }
    draw();
    var stream = canvas.captureStream(15);
    try {
      var actx = new (window.AudioContext || window.webkitAudioContext)();
      var dest = actx.createMediaStreamDestination();
      var added = 0;
      document.querySelectorAll("video, audio").forEach(function(el){
        try {
          if (el.srcObject && el.srcObject.getAudioTracks && el.srcObject.getAudioTracks().length){
            actx.createMediaStreamSource(el.srcObject).connect(dest); added++;
          }
        } catch(e){}
      });
      dest.stream.getAudioTracks().forEach(function(t){ stream.addTrack(t); });
    } catch(e){}
    var mime = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm", "video/mp4"]
      .filter(function(m){ try { return MediaRecorder.isTypeSupported(m); } catch(e){ return false; } })[0] || "";
    try {
      recorder = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 900000, audioBitsPerSecond: 64000 } : undefined);
    } catch(e){ toast(L("تعذر بدء التسجيل في هذا المتصفح.", "Could not start recording in this browser.")); cancelAnimationFrame(recDraw); return; }
    recChunks = []; recStartedAt = Date.now();
    recorder.ondataavailable = function(e){ if (e.data && e.data.size) recChunks.push(e.data); };
    recorder.onstop = saveRecording;
    recorder.start(1000);
    recIndicator(true, identity().name);
    var lbl = $("recordBtnLabel"); if (lbl) lbl.textContent = L("⏺ إيقاف 0:00", "⏺ Stop 0:00"); var _rb2 = $("recordBtn"); if (_rb2) _rb2.classList.add("recording");
    var rb = $("recordBtn"); if (rb) rb.setAttribute("aria-pressed", "true");
    try { if (window.FSM && FSM.roomSend) FSM.roomSend({ type: "recording-state", recording: true, by: identity().name }); } catch(e){}
    try { if (window.FSM && FSM.addSystemMsg) FSM.addSystemMsg(L("بدأ التسجيل — يظهر مؤشر أحمر لكل الحاضرين.", "Recording started — a red indicator shows to everyone.")); } catch(e){}
    recTimer = setInterval(function(){
      var t = $("fsmRecTime");
      var sec = Math.floor((Date.now() - recStartedAt) / 1000);
      var _mm = Math.floor(sec / 60) + ":" + ("0" + (sec % 60)).slice(-2); if (t) t.textContent = _mm; var _rl = $("recordBtnLabel"); if (_rl) _rl.textContent = L("⏺ إيقاف ", "⏺ Stop ") + _mm;
      var bytes = recChunks.reduce(function(n, c){ return n + c.size; }, 0);
      if (bytes > 38 * 1024 * 1024){ toast(L("وصل التسجيل لحد الحجم — يُوقف ويُحفظ الآن.", "Recording reached the size cap — stopping and saving now.")); stopRecording(); }
    }, 1000);
  }
  function stopRecording(){
    if (!recorder) return;
    var r = recorder; recorder = null;
    clearInterval(recTimer); cancelAnimationFrame(recDraw);
    recIndicator(false);
    var lbl = $("recordBtnLabel"); if (lbl) lbl.textContent = L("تسجيل", "Record"); var _rb3 = $("recordBtn"); if (_rb3) _rb3.classList.remove("recording");
    var rb = $("recordBtn"); if (rb) rb.setAttribute("aria-pressed", "false");
    try { if (window.FSM && FSM.roomSend) FSM.roomSend({ type: "recording-state", recording: false, by: identity().name }); } catch(e){}
    try { r.stop(); } catch(e){}
  }
  function savedToast(pid){
    var old = $("fsmRecSaved"); if (old) old.remove();
    var isGeneral = !pid || pid === "general";
    var el = document.createElement("div"); el.id = "fsmRecSaved"; el.className = "adm-rec-saved";
    el.innerHTML = "<b>" + esc(L("انحفظ التسجيل ✓", "Recording saved ✓")) + "</b> " +
      esc(isGeneral ? L("في «التسجيلات العامة» بقسم مساحات العمل.", "In General recordings in Workspaces.")
                    : L("داخل المشروع، تبويب «الاجتماعات».", "Inside the project, Meetings tab.")) +
      ' <button class="mini-btn" type="button" id="fsmRecOpen">' + esc(L("افتح التسجيل", "Open recording")) + "</button>" +
      ' <button class="mini-btn" type="button" id="fsmRecClose">✕</button>';
    document.body.appendChild(el);
    $("fsmRecClose").addEventListener("click", function(){ el.remove(); });
    $("fsmRecOpen").addEventListener("click", function(){
      el.remove();
      var go = function(){
        var w = ws();
        if (w && w.openProject) w.openProject(pid);
        setTimeout(function(){
          var tab = document.querySelector('[data-tab="meetings"]'); if (tab) tab.click();
          renderMeetings();
          var rec = document.querySelector(".adm-recording");
          if (rec) rec.scrollIntoView({ behavior: "smooth", block: "center" });
        }, 350);
      };
      if (document.body.getAttribute("data-screen") === "meeting" && window.FSM && FSM.leaveRoom)
        FSM.leaveRoom({ returnTo: "project", returnProjectId: pid, then: go });
      else go();
      setTimeout(go, 900);
    });
    setTimeout(function(){ if (el.parentNode) el.remove(); }, 30000);
  }
  function saveRecording(){
    var type = (recChunks[0] && recChunks[0].type) || "video/webm";
    var ext = type.indexOf("mp4") !== -1 ? "mp4" : "webm";
    var blob = new Blob(recChunks, { type: type });
    recChunks = [];
    var durationSec = Math.round((Date.now() - recStartedAt) / 1000);
    var pid = (window.FSM && FSM.getActiveProjectId && FSM.getActiveProjectId()) || "general";
    var name = "recording-" + new Date(recStartedAt).toISOString().slice(0, 19).replace(/[:T]/g, "-") + "." + ext;
    toast(L("جارٍ حفظ التسجيل داخل المشروع…", "Saving recording into the project…"));
    var fd = new FormData();
    fd.append("projectId", pid);
    fd.append("uploader", identity().name || "عضو الفريق");
    fd.append("uploaderEmail", identity().email || "");
    fd.append("kind", "recording");
    fd.append("file", blob, name);
    fetch("/api/files", { method: "POST", body: fd }).then(function(r){ return r.json(); }).then(function(j){
      if (!j || !j.ok || !j.file) throw new Error("upload");
      pendingRecording = { fileId: j.file.id, name: j.file.name, url: j.file.url, size: j.file.size,
                           durationSec: durationSec, startedAt: recStartedAt, by: identity().name, byEmail: identity().email || "" };
      /* attach to the live/last meeting entry of the project */
      var w = ws(); var p = w && w.getProject ? w.getProject(pid) : null;
      if (p){
        if (!Array.isArray(p.meetings)) p.meetings = [];
        var entry = p.meetings.filter(function(m){ return live && m.id === live.id; })[0] || p.meetings[0];
        if (!entry){
          entry = { id: uid("mtg_"), roomCode: (window.FSM && FSM.getRoomCode) ? FSM.getRoomCode() : "",
                    startedAt: recStartedAt, endedAt: Date.now(), attendees: [identity().name], chat: [], files: [], decisions: "" };
          p.meetings.unshift(entry);
        }
        entry.recording = pendingRecording;
        if (!(entry.files || []).some(function(f){ return f.id === j.file.id; }))
          entry.files = (entry.files || []).concat([{ id: j.file.id, name: j.file.name, uploader: identity().name }]);
        p.updatedAt = Date.now(); save(); renderMeetings();
      }
      savedToast(pid);
    }).catch(function(){
      toast(L("تعذر حفظ التسجيل على السيرفر (قد يكون الحجم أو التخزين المؤقت) — جرّب تسجيلًا أقصر.", "Could not save the recording on the server (size or temporary storage) — try a shorter recording."));
    });
  }
  window.addEventListener("fsm-recording", function(e){
    var d = e.detail || {};
    recIndicator(!!d.recording, d.by || "");
    if (d.recording) toast(L("بدأ " + (d.by || "المضيف") + " تسجيل الاجتماع.", (d.by || "The host") + " started recording this meeting."));
  });

  window.__fsmAdmin = { openSettings: openSettings, renderMeetings: renderMeetings, renderMembers: renderMembers,
                        myRole: myRole, settings: settings, canSeeRecording: canSeeRecording, isManager: isManager };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function(){ tick(); setInterval(tick, 900); });
  else { tick(); setInterval(tick, 900); }
})();
