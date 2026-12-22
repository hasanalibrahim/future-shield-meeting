/* FS-PROJROOM 2026-12-21 — Project workspace room (Hasan).
 * Lives ONLY inside the open project view (isolated from lobby/meeting):
 * presence (who is in this project now + status), Start work / Break /
 * Resume / Finish with live timer + today/project totals, manager
 * announcements + edit-details, per-person tasks with flexible window
 * and own timer/progress/notes (my tasks first, team tasks for manager),
 * activity log, join/start the project meeting from the room.
 * Timers/presence/gates are server-authoritative (/api/projects/:id/*);
 * identity is the saved profile email (no password login yet). */
(function(){
  "use strict";
  function $(id){ return document.getElementById(id); }
  function en(){ return document.documentElement.lang === "en"; }
  function L(ar, e){ return en() ? e : ar; }
  function esc(s){ return String(s == null ? "" : s).replace(/[&<>"]/g, function(c){ return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]; }); }
  function ws(){ return window.__fsmWorkspace || null; }
  function identity(){
    try { var s = JSON.parse(localStorage.getItem("tfs-identity") || "null"); if (s && s.email) return s; } catch(e){}
    try { var u = window.FSM && FSM.getUser ? FSM.getUser() : null; if (u && u.email) return u; } catch(e){}
    return { name: L("عضو الفريق","Team member"), email: "" };
  }
  function data(){ var w = ws(); return (w && w.getData) ? w.getData() : { projects: [], accounts: [] }; }
  function proj(){ var w = ws(); var id = w && w.getOpenProjectId ? w.getOpenProjectId() : ""; return id && w.getProject ? w.getProject(id) : null; }
  function myEmail(){ return String(identity().email || "").toLowerCase(); }
  function isSysMgr(){
    var em = myEmail(); if (!em) return false;
    var a = (data().accounts || []).filter(function(x){ return String(x.email||"").toLowerCase() === em; })[0];
    return !!a && (a.role === "owner" || a.role === "manager");
  }
  function isMgr(p){
    if (isSysMgr()) return true;
    var em = myEmail();
    return !!(p && em && (p.members || []).some(function(m){
      return String(m.email||"").toLowerCase() === em && (m.role === "owner" || m.role === "manager"); }));
  }
  function toast(t){ try { if (window.FSM && FSM.showToast) FSM.showToast(t); } catch(e){} }
  function fmtDur(sec){
    sec = Math.max(0, Math.round(sec || 0));
    var h = Math.floor(sec/3600), m = Math.floor((sec%3600)/60), s = sec%60;
    function p2(n){ return (n<10?"0":"")+n; }
    return h ? h+":"+p2(m)+":"+p2(s) : p2(m)+":"+p2(s);
  }
  function fmtWhen(ts){
    try { return new Date(ts).toLocaleString(en()?"en-US":"ar-IQ",{dateStyle:"medium",timeStyle:"short"}); }
    catch(e){ return ""; }
  }
  function liveSec(obj, field){
    var base = obj[field] || 0;
    var st = obj.state || obj.timerState;
    if (obj.segStart && ((field==="workSec" && st==="working") || (field==="breakSec" && st==="break")))
      base += Math.max(0, Math.round((Date.now()-obj.segStart)/1000));
    return base;
  }
  function mySession(p){
    var em = myEmail();
    return (p.workSessions || []).filter(function(w){ return w.email === em && w.state !== "done"; })[0] || null;
  }
  function totals(p, email){
    var today = new Date(); today.setHours(0,0,0,0);
    var t = { today: 0, project: 0, breakToday: 0 };
    (p.workSessions || []).forEach(function(w){
      if (email && w.email !== email) return;
      t.project += liveSec(w,"workSec");
      if ((w.startedAt||0) >= today.getTime()){ t.today += liveSec(w,"workSec"); t.breakToday += liveSec(w,"breakSec"); }
    });
    return t;
  }
  function statusOf(p){
    try {
      if (window.FSM && FSM.isInRoom && FSM.isInRoom() && FSM.getActiveProjectId && FSM.getActiveProjectId() === p.id) return "meeting";
    } catch(e){}
    var s = mySession(p);
    return s ? s.state : "here";
  }
  function statusLabel(st){
    return st==="working" ? L("يعمل الآن","Working") : st==="break" ? L("استراحة","On break")
      : st==="meeting" ? L("في اجتماع المشروع","In project meeting") : L("داخل المشروع","In project");
  }

  var presence = [], lastPid = "", sig = "", busy = false;

  function api(path, body){
    var idn = identity();
    return fetch(path, { method:"POST",
      headers:{ "Content-Type":"application/json", "x-tfs-email": idn.email || "" },
      body: JSON.stringify(Object.assign({ email: idn.email || "", name: idn.name || "" }, body || {})) })
      .then(function(r){ return r.json().then(function(j){ return { ok: r.ok, j: j }; }); });
  }
  function act(action, extra){
    var p = proj(); if (!p || busy) return;
    busy = true;
    api("/api/projects/" + encodeURIComponent(p.id) + "/action", Object.assign({ action: action }, extra || {}))
      .then(function(out){
        busy = false;
        if (!out.ok || !out.j.ok){ toast((out.j && out.j.error) || L("تعذّر تنفيذ الإجراء.","Action failed.")); return; }
        if (out.j.project){
          var d = data(), ix = -1;
          d.projects.forEach(function(x,i){ if (x.id === p.id) ix = i; });
          if (ix >= 0) d.projects[ix] = out.j.project;
        }
        if (out.j.presence) presence = out.j.presence;
        sig = "";
        var w = ws(); if (w && w.renderProjectView) w.renderProjectView();
        render();
      })
      .catch(function(){ busy = false; toast(L("لا اتصال بالسيرفر — المؤقّت يحتاج السيرفر حتى يراه الفريق.","No server connection — timers need the server so the team can see them.")); });
  }
  function heartbeat(){
    var p = proj(); if (!p || !myEmail()) return;
    api("/api/projects/" + encodeURIComponent(p.id) + "/presence", { status: statusOf(p) })
      .then(function(out){ if (out.j && out.j.presence){ presence = out.j.presence; renderPresence(); } })
      .catch(function(){});
  }

  function ensurePanel(){
    var pv = $("projectView"); if (!pv) return null;
    var panel = $("prRoom");
    if (!panel){
      panel = document.createElement("section");
      panel.id = "prRoom"; panel.className = "pr-room";
      var head = pv.querySelector(".ws-proj-head");
      if (head && head.nextSibling) pv.insertBefore(panel, head.nextSibling);
      else pv.appendChild(panel);
    }
    return panel;
  }

  function taskCard(p, t, mine){
    var st = t.timerState || "idle";
    var win = (t.windowStart || t.windowEnd)
      ? L("وقت مرن: ","Flexible window: ") + esc((t.windowStart||"").replace("T"," ")) + " ← " + esc((t.windowEnd||"").replace("T"," "))
      : (t.due ? L("الاستحقاق: ","Due: ") + esc(t.due) : L("بدون وقت ثابت — أنجزها بالوقت الذي يناسبك","No fixed time — do it when it suits you"));
    var btns = "";
    if (mine || isMgr(p)){
      if (st === "idle" || st === "done") btns += '<button class="pill-btn gold pr-act" data-a="task-start" data-id="'+esc(t.id)+'">▶ '+L("ابدأ المهمة","Start task")+'</button>';
      if (st === "working") btns += '<button class="pill-btn pr-act" data-a="task-break" data-id="'+esc(t.id)+'">☕ '+L("استراحة","Break")+'</button>';
      if (st === "break") btns += '<button class="pill-btn gold pr-act" data-a="task-resume" data-id="'+esc(t.id)+'">▶ '+L("استئناف","Resume")+'</button>';
      if (st === "working" || st === "break") btns += '<button class="pill-btn pr-act" data-a="task-finish" data-id="'+esc(t.id)+'">■ '+L("إنهاء","Finish")+'</button>';
    }
    return '<article class="pr-task st-'+esc(st)+'">' +
      '<div class="pr-task-head"><b>'+esc(t.title)+'</b>' +
      '<span class="pr-pill '+(t.status==="done"?"ok":st==="working"?"work":st==="break"?"brk":"")+'">' +
        esc(t.status==="done" ? L("مكتملة","Done") : statusLabel(st==="idle"?"here":st)) + '</span></div>' +
      (t.details ? '<p class="pr-dim">'+esc(t.details)+'</p>' : "") +
      '<p class="pr-meta">'+esc(L("المسؤول: ","Assignee: ")+(t.assignee||"—"))+' · '+win+'</p>' +
      '<div class="pr-progress"><span style="width:'+(t.progress||0)+'%"></span></div>' +
      '<p class="pr-meta">'+L("التقدّم","Progress")+' '+(t.progress||0)+'٪ · ⏱ <span class="pr-live" data-task="'+esc(t.id)+'">'+fmtDur(liveSec(t,"workSec"))+'</span>' +
        (t.breakSec ? ' · ☕ '+fmtDur(liveSec(t,"breakSec")) : "") + '</p>' +
      (t.notes ? '<p class="pr-dim">📝 '+esc(t.notes)+'</p>' : "") +
      (mine ? '<div class="pr-row"><label class="pr-dim">'+L("تقدّمي ٪","My progress %")+
        ' <input type="range" min="0" max="100" step="5" value="'+(t.progress||0)+'" class="pr-prog" data-id="'+esc(t.id)+'"></label>' +
        '<input class="pr-notes" data-id="'+esc(t.id)+'" maxlength="2000" placeholder="'+esc(L("ملاحظة على المهمة…","Task note…"))+'" value="'+esc(t.notes||"")+'">' +
        '<button class="mini-btn pr-save-prog" data-id="'+esc(t.id)+'">'+L("حفظ التقدّم","Save progress")+'</button></div>' : "") +
      submissionHtml(p, t, mine) +
      '<div class="pr-row">'+btns+'</div></article>';
  }

  function subStatusLabel(st){
    return st === "approved" ? L("معتمدة من المدير ✓","Approved by manager ✓")
      : st === "changes-requested" ? L("المدير طلب تعديلات","Manager requested changes")
      : L("مثبّتة — بانتظار مراجعة المدير","Submitted — awaiting manager review");
  }
  function submissionHtml(p, t, mine){
    var sub = t.submission, out = "";
    if (sub){
      out += '<div class="pr-sub"><b>📌 '+esc(subStatusLabel(sub.status))+'</b>' +
        '<p class="pr-meta">'+esc(L("ثبّتها ","Submitted by ")+sub.by)+' · '+esc(fmtWhen(sub.submittedAt))+
        ' · ⏱ '+fmtDur(sub.workSec)+' · '+sub.progress+'٪</p>' +
        (sub.notes ? '<p class="pr-dim">'+esc(sub.notes)+'</p>' : "") +
        ((sub.files||[]).length ? '<p class="pr-meta">📎 '+sub.files.map(function(f){ return esc(f.name); }).join("، ")+'</p>' : "") +
        ((sub.links||[]).length ? '<p class="pr-meta">🔗 '+sub.links.map(function(u){
          return '<a href="'+esc(u)+'" target="_blank" rel="noopener noreferrer">'+esc(u)+'</a>'; }).join(" · ")+'</p>' : "") +
        (sub.review && sub.review.note ? '<p class="pr-review-note">🧑‍💼 '+esc(sub.review.by)+': '+esc(sub.review.note)+'</p>' : "") +
        '</div>';
    }
    if (mine && (!sub || sub.status === "changes-requested")){
      var files = (p.files || []).filter(function(f){ return f.kind !== "recording" && !/^recording-/i.test(f.name||""); });
      out += '<div class="pr-submit"><b>'+L("ثبتها — تسليم للمراجعة","Submit for manager review (ثبتها)")+'</b>' +
        '<textarea class="pr-sub-notes" data-id="'+esc(t.id)+'" rows="2" maxlength="4000" placeholder="'+
          esc(L("تفاصيل الإنجاز: ماذا عملت؟ ملاحظاتك…","What was done? Your notes…"))+'"></textarea>' +
        '<input class="pr-sub-links" data-id="'+esc(t.id)+'" placeholder="'+
          esc(L("روابط (كل رابط بسطر أو مفصول بمسافة)","Links (one per line or space-separated)"))+'">' +
        (files.length ? '<div class="pr-row">'+files.map(function(f){
          return '<label class="pr-dim"><input type="checkbox" class="pr-sub-file" data-id="'+esc(t.id)+'" value="'+esc(f.id)+'"> 📎 '+esc(f.name)+'</label>';
        }).join("")+'</div>' : '<p class="pr-dim">'+L("لإرفاق ملف: ارفعه أولًا من تبويب الملفات ثم اختره هنا.","To attach a file: upload it in the Files tab first, then pick it here.")+'</p>') +
        '<button class="pill-btn gold pr-submit-btn" data-id="'+esc(t.id)+'">📌 '+L("ثبتها / إرسال للمراجعة","Submit for review")+'</button></div>';
    }
    return out;
  }
  var reviewData = null, reviewPid = "";
  function fetchReview(p){
    if (!isMgr(p)) return;
    var idn = identity();
    fetch("/api/projects/" + encodeURIComponent(p.id) + "/review?as=" + encodeURIComponent(idn.email||""),
      { headers: { "x-tfs-email": idn.email || "" } })
      .then(function(r){ return r.json(); })
      .then(function(j){ if (j && j.ok){ reviewData = j.review; reviewPid = p.id; renderReview(); } })
      .catch(function(){});
  }
  function renderReview(){
    var box = $("prReview"); if (!box || !reviewData) return;
    var p = proj(); if (!p || reviewPid !== p.id) return;
    var submitted = reviewData.tasks.filter(function(t){ return t.submission; });
    var pending = submitted.filter(function(t){ return t.submission.status === "submitted"; });
    var done = submitted.filter(function(t){ return t.submission.status !== "submitted"; });
    function revCard(t){
      var sub = t.submission;
      return '<article class="pr-task"><div class="pr-task-head"><b>'+esc(t.title)+'</b>' +
        '<span class="pr-pill '+(sub.status==="approved"?"ok":"brk")+'">'+esc(subStatusLabel(sub.status))+'</span></div>' +
        '<p class="pr-meta">'+esc(L("من: ","By: ")+(t.assignee||sub.by))+' ('+esc(t.assigneeEmail)+') · '+
          esc(fmtWhen(sub.submittedAt))+' · ⏱ '+fmtDur(sub.workSec)+
          (sub.breakSec ? ' · ☕ '+fmtDur(sub.breakSec) : "")+' · '+sub.progress+'٪</p>' +
        (sub.notes ? '<p class="pr-dim">'+esc(sub.notes)+'</p>' : "") +
        ((sub.files||[]).length ? '<p class="pr-meta">📎 '+sub.files.map(function(f){
          return '<a href="/api/files/'+esc(f.id)+'?as='+encodeURIComponent(identity().email||"")+'" target="_blank" rel="noopener noreferrer">'+esc(f.name)+'</a>'; }).join("، ")+'</p>' : "") +
        ((sub.links||[]).length ? '<p class="pr-meta">🔗 '+sub.links.map(function(u){
          return '<a href="'+esc(u)+'" target="_blank" rel="noopener noreferrer">'+esc(u)+'</a>'; }).join(" · ")+'</p>' : "") +
        (sub.review ? '<p class="pr-meta">🧑‍💼 '+esc(sub.review.by)+' · '+esc(fmtWhen(sub.review.at))+
          ' · '+L("دقة","Accuracy")+' '+(sub.review.accuracy||"—")+'/5 · '+L("جودة","Quality")+' '+(sub.review.quality||"—")+'/5'+
          (sub.review.note ? ' · '+esc(sub.review.note) : "")+'</p>' : "") +
        (sub.status === "submitted" ?
          '<div class="pr-row"><label class="pr-dim">'+L("الدقة","Accuracy")+
          ' <select class="pr-acc" data-id="'+esc(t.id)+'">'+[5,4,3,2,1].map(function(n){return '<option>'+n+'</option>';}).join("")+'</select></label>' +
          '<label class="pr-dim">'+L("الجودة","Quality")+
          ' <select class="pr-qual" data-id="'+esc(t.id)+'">'+[5,4,3,2,1].map(function(n){return '<option>'+n+'</option>';}).join("")+'</select></label>' +
          '<input class="pr-rev-note" data-id="'+esc(t.id)+'" maxlength="2000" placeholder="'+esc(L("ملاحظة المراجعة…","Review note…"))+'"></div>' +
          '<div class="pr-row"><button class="pill-btn gold pr-approve" data-id="'+esc(t.id)+'">✓ '+L("اعتماد","Approve")+'</button>' +
          '<button class="pill-btn pr-changes" data-id="'+esc(t.id)+'">↩ '+L("طلب تعديلات","Request changes")+'</button></div>' : "") +
        '</article>';
    }
    var totalsHtml = (reviewData.perPerson||[]).map(function(x){
      return '<span class="pr-chip">'+esc(x.name)+': ⏱ '+fmtDur(x.workSec)+' · '+x.sessions+' '+L("جلسة","sessions")+'</span>';
    }).join(" ");
    box.innerHTML =
      '<b>🧑‍💼 '+L("مراجعة المدير (خاصة بالمدير والمسؤول)","Manager Review (manager only)")+'</b>' +
      '<p class="pr-meta">'+L("بانتظار المراجعة","Awaiting review")+': '+pending.length+
        ' · '+L("معتمدة/مراجعة","Reviewed")+': '+done.length+
        ' · '+L("حالة المشروع","Project status")+': <b>'+esc(reviewData.project.status)+'</b></p>' +
      (pending.length ? pending.map(revCard).join("") : '<p class="pr-dim">'+L("لا مهام بانتظار المراجعة.","Nothing awaiting review.")+'</p>') +
      (done.length ? '<b class="pr-team-title">'+L("مهام الفريق المكتملة والمراجعة","Completed & reviewed team tasks")+'</b>' + done.map(revCard).join("") : "") +
      '<div class="pr-summary"><b>📋 '+L("تقرير ملخّص المشروع","Project summary report")+'</b>' +
      '<p class="pr-meta">'+totalsHtml+'</p>' +
      (reviewData.project.summary ? '<p class="pr-dim">'+esc(reviewData.project.summary)+'</p>' : "") +
      '<div class="pr-row"><select id="prProjStatus">' +
        [["active",L("نشط","Active")],["complete",L("مكتمل","Complete")],["delivered",L("تم التسليم","Delivered")],["archived",L("مؤرشف","Archived")]]
        .map(function(o){ return '<option value="'+o[0]+'"'+(reviewData.project.status===o[0]?" selected":"")+'>'+esc(o[1])+'</option>'; }).join("") +
      '</select><button class="mini-btn" id="prCopyReport">'+L("نسخ التقرير (JSON)","Copy report (JSON)")+'</button></div>' +
      '<textarea id="prSummaryText" rows="3" maxlength="8000" placeholder="'+
        esc(L("ملخّص إنجاز المشروع عند الإكمال/التسليم…","Completion/delivery summary…"))+'">'+esc(reviewData.project.summary||"")+'</textarea>' +
      '<button class="pill-btn gold" id="prCompleteBtn">'+L("حفظ حالة المشروع والملخّص","Save project status & summary")+'</button></div>';
    box.querySelectorAll(".pr-approve,.pr-changes").forEach(function(b){
      b.addEventListener("click", function(){
        var id = b.getAttribute("data-id");
        var q = function(sel){ var n = box.querySelector(sel+'[data-id="'+id+'"]'); return n ? n.value : ""; };
        act("task-review", { taskId: id,
          decision: b.classList.contains("pr-approve") ? "approved" : "changes-requested",
          note: q(".pr-rev-note"), accuracy: Number(q(".pr-acc")) || 0, quality: Number(q(".pr-qual")) || 0 });
      });
    });
    var cb = $("prCompleteBtn");
    if (cb) cb.addEventListener("click", function(){
      act("project-complete", { status: $("prProjStatus").value, summary: $("prSummaryText").value });
    });
    var cp = $("prCopyReport");
    if (cp) cp.addEventListener("click", function(){
      var txt = JSON.stringify(reviewData, null, 2);
      if (navigator.clipboard && navigator.clipboard.writeText)
        navigator.clipboard.writeText(txt).then(function(){ toast(L("نُسخ التقرير.","Report copied.")); });
    });
  }
  function renderPresence(){
    var box = $("prPresence"); if (!box) return;
    var p = proj(); if (!p) return;
    if (!presence.length){ box.innerHTML = '<span class="pr-dim">'+L("جارٍ جلب الحاضرين…","Loading presence…")+'</span>'; return; }
    box.innerHTML = presence.map(function(x){
      return '<span class="pr-person"><span class="pr-dot '+esc(x.status)+'"></span><b>'+esc(x.name)+'</b>' +
        '<small>'+esc(statusLabel(x.status))+'</small></span>';
    }).join("");
  }

  function render(){
    var p = proj(); var panel = ensurePanel(); if (!panel) return;
    if (!p){ panel.innerHTML = ""; lastPid = ""; return; }
    var mgr = isMgr(p), em = myEmail(), sess = mySession(p), tot = totals(p, em);
    var tasks = (p.tasks || []).slice();
    var mine = tasks.filter(function(t){ return t.assigneeEmail === em; });
    var team = tasks.filter(function(t){ return t.assigneeEmail !== em; });
    var people = {};
    (data().accounts || []).forEach(function(a){ if (a.email) people[String(a.email).toLowerCase()] = a.name || a.email; });
    (p.members || []).forEach(function(m){ if (m.email) people[String(m.email).toLowerCase()] = m.name || m.email; });
    var opts = Object.keys(people).map(function(k){
      return '<option value="'+esc(k)+'" data-name="'+esc(people[k])+'">'+esc(people[k])+' ('+esc(k)+')</option>'; }).join("");
    var latestMeeting = (p.meetings || []).filter(function(m){ return m.roomCode; })[0];
    var anns = (p.announcements || []).slice().reverse();
    var acts = (p.activity || []).slice().reverse().slice(0, 30);
    var teamTotals = "";
    if (mgr){
      var byEmail = {};
      (p.workSessions || []).forEach(function(w){ byEmail[w.email] = w.name || w.email; });
      teamTotals = Object.keys(byEmail).map(function(k){
        var tt = totals(p, k);
        return '<span class="pr-chip">'+esc(byEmail[k])+': '+L("اليوم","today")+' '+fmtDur(tt.today)+' · '+L("المشروع","project")+' '+fmtDur(tt.project)+'</span>';
      }).join(" ");
    }
    panel.innerHTML =
    '<div class="pr-head"><h3>🏢 '+L("غرفة عمل المشروع","Project workspace room")+
      (p.status && p.status !== "active" ? ' <span class="pr-pill ok">'+esc(p.status)+'</span>' : "")+'</h3>' +
      '<span class="pr-dim">'+L("مساحة خاصة بهذا المشروع: الحاضرون والعمل والمهام والتحديثات والنشاط.","A dedicated space for this project: presence, work, tasks, updates and activity.")+'</span></div>' +

    '<div class="pr-card"><b>'+L("من داخل المشروع الآن","Who is in this project now")+'</b>' +
      '<div id="prPresence" class="pr-presence"></div></div>' +

    '<div class="pr-card pr-work"><div><b>'+L("وقت عملي في هذا المشروع","My work time in this project")+'</b>' +
      '<div class="pr-timer" id="prTimer">'+fmtDur(sess ? liveSec(sess,"workSec") : 0)+'</div>' +
      '<p class="pr-meta">'+(sess ? esc(statusLabel(sess.state))+' · '+L("بدأ","started")+' '+esc(fmtWhen(sess.startedAt)) : L("لم تبدأ العمل بعد","Work not started yet")) +
      ' · '+L("مجموع اليوم","Total today")+' <b>'+fmtDur(tot.today)+'</b> · '+L("مجموع المشروع","Project total")+' <b>'+fmtDur(tot.project)+'</b>' +
      (tot.breakToday ? ' · ☕ '+fmtDur(tot.breakToday) : "") + '</p>' +
      (teamTotals ? '<p class="pr-meta">'+teamTotals+'</p>' : "") + '</div>' +
      '<div class="pr-row">' +
      (!sess ? '<button class="pill-btn gold" id="prWorkStart">▶ '+L("بدأ العمل","Start work")+'</button>' : "") +
      (sess && sess.state === "working" ? '<button class="pill-btn" id="prWorkBreak">☕ '+L("استراحة","Pause / Break")+'</button>' : "") +
      (sess && sess.state === "break" ? '<button class="pill-btn gold" id="prWorkResume">▶ '+L("استئناف العمل","Resume")+'</button>' : "") +
      (sess ? '<button class="pill-btn" id="prWorkFinish">■ '+L("إنهاء العمل","Finish / Stop")+'</button>' : "") +
      '<button class="pill-btn" id="prJoinMeeting">🎥 '+(latestMeeting ? L("انضم لاجتماع المشروع","Join project meeting") : L("ابدأ اجتماع المشروع","Start project meeting"))+'</button>' +
      '</div></div>' +

    '<div class="pr-card"><b>📣 '+L("تحديثات وإعلانات المشروع","Project updates & announcements")+'</b>' +
      (anns.length ? anns.map(function(a){
        return '<div class="pr-ann"><p>'+esc(a.text)+'</p><small>'+esc(a.author)+' · '+esc(fmtWhen(a.createdAt))+'</small></div>';
      }).join("") : '<p class="pr-dim">'+L("لا تحديثات بعد.","No updates yet.")+'</p>') +
      (mgr ? '<div class="pr-row"><input id="prAnnText" maxlength="2000" placeholder="'+esc(L("اكتب تحديثًا أو إعلانًا للفريق…","Write an update or announcement…"))+'">' +
        '<button class="pill-btn gold" id="prAnnBtn">'+L("نشر التحديث","Post update")+'</button></div>'
        : '<p class="pr-dim">'+L("نشر التحديثات للمدير والمسؤول فقط.","Only the manager/responsible posts updates.")+'</p>') +
      (mgr ? '<details class="pr-edit"><summary>'+L("تعديل تفاصيل المشروع (مدير فقط)","Edit project details (manager only)")+'</summary>' +
        '<div class="pr-row"><input id="prEditName" maxlength="120" value="'+esc(p.name)+'">' +
        '<input id="prEditDesc" maxlength="500" value="'+esc(p.description||"")+'" placeholder="'+esc(L("وصف المشروع","Project description"))+'">' +
        '<button class="mini-btn" id="prEditBtn">'+L("حفظ التفاصيل","Save details")+'</button></div></details>' : "") +
      '</div>' +

    '<div class="pr-card"><b>✅ '+L("مهامي","My tasks")+'</b>' +
      (mine.length ? mine.map(function(t){ return taskCard(p,t,true); }).join("")
        : '<p class="pr-dim">'+L("لا مهام مسندة إليك في هذا المشروع بعد.","No tasks assigned to you in this project yet.")+'</p>') +
      (mgr && team.length ? '<b class="pr-team-title">👥 '+L("مهام الفريق","Team tasks")+'</b>' +
        team.map(function(t){ return taskCard(p,t,false); }).join("") : "") +
      '<form id="prAssignForm" class="pr-assign">' +
        '<b>'+(mgr ? L("إسناد مهمة (وقت مرن يناسب الشخص)","Assign a task (flexible time that suits them)") : L("مهمة جديدة لي","New task for me"))+'</b>' +
        '<input id="prTaskTitle" maxlength="200" placeholder="'+esc(L("عنوان المهمة *","Task title *"))+'">' +
        '<input id="prTaskDetails" maxlength="1000" placeholder="'+esc(L("تفاصيل (اختياري)","Details (optional)"))+'">' +
        (mgr ? '<select id="prTaskAssignee">'+opts+'</select>' : "") +
        '<label class="pr-dim">'+L("من (اختياري)","From (optional)")+' <input id="prTaskFrom" type="datetime-local"></label>' +
        '<label class="pr-dim">'+L("إلى / آخر موعد (اختياري)","Until / deadline (optional)")+' <input id="prTaskTo" type="datetime-local"></label>' +
        '<button class="pill-btn gold" type="submit">'+(mgr ? L("أسند المهمة","Assign task") : L("أضف مهمتي","Add my task"))+'</button>' +
        '<small class="pr-dim">'+L("الوقت مرن: نافذة أو موعد نهائي، بدون ساعة دخول ثابتة.","Flexible: a window or deadline, no fixed clock-in.")+'</small>' +
      '</form></div>' +

    (mgr ? '<div class="pr-card pr-review" id="prReview"><b>🧑‍💼 '+L("مراجعة المدير","Manager Review")+'</b><p class="pr-dim">'+L("جارٍ الجلب…","Loading…")+'</p></div>' : "") +
    '<div class="pr-card"><b>🕘 '+L("سجل نشاط المشروع","Project activity log")+'</b>' +
      (acts.length ? '<ul class="pr-activity">' + acts.map(function(a){
        return '<li><b>'+esc(a.by)+'</b> '+esc(a.text)+' <small>'+esc(fmtWhen(a.at))+'</small></li>';
      }).join("") + '</ul>' : '<p class="pr-dim">'+L("لا نشاط مسجل بعد.","No activity yet.")+'</p>') +
      '</div>';

    renderPresence();
    wire(p, latestMeeting);
    if (mgr) fetchReview(p);
  }

  function wire(p, latestMeeting){
    function on(id, fn){ var n = $(id); if (n) n.addEventListener("click", fn); }
    on("prWorkStart", function(){ act("work-start"); });
    on("prWorkBreak", function(){ act("work-break"); });
    on("prWorkResume", function(){ act("work-resume"); });
    on("prWorkFinish", function(){ act("work-finish"); });
    on("prJoinMeeting", function(){
      var w = ws();
      if (latestMeeting && window.FSM && FSM.enterRoom){
        var idn = identity();
        FSM.enterRoom(idn.name, idn.email, latestMeeting.roomCode,
          { projectId: p.id, returnTo: "project", returnProjectId: p.id });
      } else if (w && w.startMeetingFromProject) w.startMeetingFromProject(p.id);
    });
    on("prAnnBtn", function(){
      var t = ($("prAnnText").value || "").trim(); if (!t) return;
      act("announce", { text: t });
    });
    on("prEditBtn", function(){
      act("edit-details", { name: $("prEditName").value, description: $("prEditDesc").value });
    });
    var form = $("prAssignForm");
    if (form) form.addEventListener("submit", function(ev){
      ev.preventDefault();
      var sel = $("prTaskAssignee");
      var opt = sel && sel.options[sel.selectedIndex];
      act("task-assign", {
        title: ($("prTaskTitle").value || "").trim(),
        details: ($("prTaskDetails").value || "").trim(),
        assigneeEmail: sel ? sel.value : myEmail(),
        assignee: opt ? (opt.getAttribute("data-name") || "") : identity().name,
        windowStart: $("prTaskFrom").value || "",
        windowEnd: $("prTaskTo").value || ""
      });
    });
    document.querySelectorAll("#prRoom .pr-act").forEach(function(b){
      b.addEventListener("click", function(){
        act(b.getAttribute("data-a"), { taskId: b.getAttribute("data-id") });
      });
    });
    document.querySelectorAll("#prRoom .pr-submit-btn").forEach(function(b){
      b.addEventListener("click", function(){
        var id = b.getAttribute("data-id");
        var notes = document.querySelector('#prRoom .pr-sub-notes[data-id="'+id+'"]');
        var links = document.querySelector('#prRoom .pr-sub-links[data-id="'+id+'"]');
        var range = document.querySelector('#prRoom .pr-prog[data-id="'+id+'"]');
        var fileIds = [];
        document.querySelectorAll('#prRoom .pr-sub-file[data-id="'+id+'"]:checked').forEach(function(c){ fileIds.push(c.value); });
        act("task-submit", { taskId: id,
          submitNotes: notes ? notes.value : "",
          links: links ? links.value.split(/[\s,]+/).filter(Boolean) : [],
          fileIds: fileIds,
          progress: range ? Number(range.value) : undefined });
      });
    });
    document.querySelectorAll("#prRoom .pr-save-prog").forEach(function(b){
      b.addEventListener("click", function(){
        var id = b.getAttribute("data-id");
        var range = document.querySelector('#prRoom .pr-prog[data-id="'+id+'"]');
        var notes = document.querySelector('#prRoom .pr-notes[data-id="'+id+'"]');
        act("task-progress", { taskId: id,
          progress: range ? Number(range.value) : 0,
          notes: notes ? notes.value : "" });
      });
    });
  }

  function gateNewProjectButtons(){
    /* Manager/responsible adds projects: hide create buttons for members
       once a manager account exists (server enforces the same rule). */
    var hasMgr = (data().accounts || []).some(function(a){ return a.role === "owner" || a.role === "manager"; });
    var show = !hasMgr || isSysMgr();
    ["wsNewProjectBtn","wsEmptyNewBtn"].forEach(function(id){
      var n = $(id); if (n) n.style.display = show ? "" : "none";
    });
  }

  function signature(p){
    if (!p) return "";
    return [p.id, p.updatedAt, (p.tasks||[]).length, (p.announcements||[]).length,
      (p.activity||[]).length, (p.workSessions||[]).length, en()?"en":"ar"].join("|");
  }
  function typingInPanel(){
    var a = document.activeElement;
    return !!(a && $("prRoom") && $("prRoom").contains(a) &&
      /INPUT|TEXTAREA|SELECT/.test(a.tagName || ""));
  }

  setInterval(function(){
    gateNewProjectButtons();
    var p = proj();
    var pv = $("projectView");
    if (!p || !pv || pv.classList.contains("hidden")){
      if (lastPid){ /* left the project: say goodbye to presence */
        var idn = identity();
        if (idn.email) api("/api/projects/" + encodeURIComponent(lastPid) + "/presence", { leave: true }).catch(function(){});
        lastPid = ""; presence = [];
      }
      return;
    }
    if (p.id !== lastPid){ lastPid = p.id; sig = ""; heartbeat(); }
    var s = signature(p);
    if (s !== sig && !typingInPanel()){ sig = s; render(); }
    /* live timer text only — no re-render churn */
    var sess = mySession(p), timer = $("prTimer");
    if (timer && sess) timer.textContent = fmtDur(liveSec(sess,"workSec"));
    document.querySelectorAll("#prRoom .pr-live").forEach(function(n){
      var t = (p.tasks || []).filter(function(x){ return x.id === n.getAttribute("data-task"); })[0];
      if (t) n.textContent = fmtDur(liveSec(t,"workSec"));
    });
  }, 1000);
  setInterval(heartbeat, 15000);
  window.addEventListener("fsm-lang", function(){ sig = ""; });
  window.__fsmProjectRoom = { render: render, heartbeat: heartbeat };
})();
