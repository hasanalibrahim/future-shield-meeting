/* FS-NAVORG 2026-12-21 — organisation layer (Hasan: no chaos).
 * Three clear places: الاجتماع الرئيسي | مساحات العمل | الإعدادات.
 * Breadcrumb shows where you are; project meeting <-> workspace linked
 * with named chips/buttons; standalone meeting labelled اجتماع مستقل.
 * Project room organised into tabs; nothing deleted, only relocated. */
(function(){
  "use strict";
  function $(id){ return document.getElementById(id); }
  function en(){ return document.documentElement.lang === "en"; }
  function L(ar,e){ return en()?e:ar; }
  function esc(s){ return String(s==null?"":s).replace(/[&<>"']/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];}); }
  var dashMode = "projects"; /* meeting | projects */

  /* ---------- top-level nav + breadcrumb ---------- */
  function ensureCrumb(){
    var nav = document.querySelector(".app-nav"); if(!nav) return null;
    var c = $("fsmCrumb");
    if(!c){
      c = document.createElement("div"); c.id = "fsmCrumb"; c.className = "fsm-crumb";
      c.setAttribute("aria-label", L("أنت هنا","You are here"));
      nav.parentNode.insertBefore(c, nav.nextSibling);
    }
    return c;
  }
  function setDashMode(mode){
    dashMode = mode;
    document.body.setAttribute("data-dash", mode);
    var mb = $("dashNewMeetingBtn"), pb = $("dashProjectsBtn");
    if(mb) mb.classList.toggle("active", mode === "meeting");
    if(pb) pb.classList.toggle("active", mode === "projects");
    renderCrumb();
  }
  function renderCrumb(){
    var c = ensureCrumb(); if(!c) return;
    var screen = document.body.getAttribute("data-screen") || "landing";
    var parts = [];
    if(screen === "project"){
      var t = $("wsProjTitle");
      parts = [L("مساحات العمل","Workspaces"), (t && t.textContent) || L("مشروع","Project")];
    } else if(screen === "dashboard"){
      parts = [dashMode === "meeting" ? L("الاجتماع الرئيسي","Main meeting") : L("مساحات العمل / المشاريع","Workspaces / Projects")];
    } else { c.innerHTML = ""; c.style.display = "none"; return; }
    c.style.display = "";
    c.innerHTML = '<span class="fsm-crumb-here">'+L("أنت هنا:","You are here:")+'</span> ' +
      parts.map(function(p,i){
        return (i ? '<span class="fsm-crumb-sep">‹</span>' : '') +
          '<b class="'+(i===parts.length-1?"fsm-crumb-now":"")+'">'+esc(p)+'</b>';
      }).join(" ");
  }
  function wireNav(){
    var mb = $("dashNewMeetingBtn"), pb = $("dashProjectsBtn");
    if(mb && !mb.__navOrg){
      mb.__navOrg = 1;
      /* capture: nav button now OPENS the main-meeting section (clear place),
         it no longer starts a meeting instantly (that was the loop confusion).
         Starting/joining stays on the two big buttons inside the section. */
      mb.addEventListener("click", function(ev){
        ev.preventDefault(); ev.stopImmediatePropagation();
        if(window.FSM && FSM.showDashboard) FSM.showDashboard();
        setDashMode("meeting"); window.scrollTo(0,0);
      }, true);
    }
    if(pb && !pb.__navOrg){
      pb.__navOrg = 1;
      pb.addEventListener("click", function(){ setDashMode("projects"); });
    }
    /* relabel clearly, both languages */
    if(mb){ var s = mb.querySelector("span"); if(s) s.textContent = L("الاجتماع الرئيسي","Main meeting"); }
    if(pb) pb.textContent = L("مساحات العمل","Workspaces");
    var title = document.querySelector(".app-nav-title");
    if(title) title.textContent = "The Future Shield";
    /* settings active state */
    var sb = $("dashSettingsBtn");
    if(sb){
      var modal = $("fsmSettingsModal");
      sb.classList.toggle("active", !!(modal && !modal.classList.contains("hidden")));
    }
    if(!document.body.getAttribute("data-dash")) setDashMode("projects");
    renderCrumb();
  }

  /* ---------- meeting <-> project link chip ---------- */
  function meetingChip(){
    var bar = document.querySelector(".room-id"); if(!bar) return;
    var chip = $("fsmMeetingKind");
    if(!chip){
      chip = document.createElement("span"); chip.id = "fsmMeetingKind"; chip.className = "fsm-kind";
      var info = $("roomInfoBtn");
      if(info) bar.insertBefore(chip, info); else bar.appendChild(chip);
    }
    var pid = "";
    try { pid = (window.FSM && FSM.getActiveProjectId) ? FSM.getActiveProjectId() : ""; } catch(e){}
    var p = null;
    try { var w = window.__fsmWorkspace; if(pid && w && w.getProject) p = w.getProject(pid); } catch(e){}
    var html;
    if(pid && p){
      html = '<span class="fsm-kind-proj">🏢 '+L("اجتماع مشروع:","Project meeting:")+' <b>'+esc(p.name)+'</b></span>' +
        '<button class="mini-btn fsm-kind-btn" id="fsmToWorkspace" type="button">📂 '+L("مساحة عمل المشروع","Project workspace")+'</button>';
    } else if(pid){
      html = '<span class="fsm-kind-proj">🏢 '+L("اجتماع مشروع","Project meeting")+'</span>' +
        '<button class="mini-btn fsm-kind-btn" id="fsmToWorkspace" type="button">📂 '+L("مساحة عمل المشروع","Project workspace")+'</button>';
    } else {
      html = '<span class="fsm-kind-solo">🎥 '+L("اجتماع مستقل","Standalone meeting")+'</span>';
    }
    if(chip.__html !== html){
      chip.__html = html; chip.innerHTML = html;
      var b = $("fsmToWorkspace");
      if(b) b.addEventListener("click", function(){
        var ob = $("openProjectBtn"); if(ob) ob.click();
      });
    }
  }

  /* ---------- project room organisation ---------- */
  var TABS = [
    ["overview","🧭","نظرة عامة","Overview"],
    ["mytasks","✅","مهامي","My tasks"],
    ["meetings","🎥","الاجتماعات","Meetings"],
    ["files","📁","الملفات","Files"],
    ["members","👥","الفريق","Team"],
    ["review","🧑‍💼","مراجعة المدير","Manager review"]
  ];
  function ensureTabs(){
    var bar = document.querySelector(".ws-tabs"); if(!bar) return;
    TABS.forEach(function(t){
      if(!bar.querySelector('[data-tab="'+t[0]+'"]')){
        var b = document.createElement("button");
        b.className = "tab-btn"; b.type = "button"; b.setAttribute("role","tab");
        b.setAttribute("data-tab", t[0]); b.id = "fsmTab-" + t[0];
        b.innerHTML = '<span aria-hidden="true">'+t[1]+'</span> <span class="fsm-tab-label"></span>';
        b.addEventListener("click", function(){ selectTab(t[0]); });
        bar.appendChild(b);
      }
      var btn = bar.querySelector('[data-tab="'+t[0]+'"]');
      var lab = btn.querySelector(".fsm-tab-label");
      if(lab) lab.textContent = L(t[2], t[3]);
    });
    /* order tabs as TABS, hide old duplicate/secondary tab buttons
       (their panels move inside Overview / My tasks — nothing deleted) */
    TABS.forEach(function(t){ bar.appendChild(bar.querySelector('[data-tab="'+t[0]+'"]')); });
    ["tasks","notes","links"].forEach(function(k){
      var b = bar.querySelector('[data-tab="'+k+'"]');
      if(b) b.style.display = "none";
    });
    var mb = bar.querySelector('[data-tab="members"]');
    if(mb){ var sp = mb.querySelector("span"); if(sp && !sp.classList.contains("count")) sp.textContent = "👥 " + L("الفريق","Team"); }
    /* review tab only when manager review exists */
    var rb = bar.querySelector('[data-tab="review"]');
    if(rb) rb.style.display = $("prReview") ? "" : "none";
    /* panels */
    ["overview","mytasks","review"].forEach(function(k){
      if(!$("wsTab-"+k)){
        var d = document.createElement("div");
        d.className = "ws-tab-panel hidden"; d.id = "wsTab-" + k;
        var pv = $("projectView"); if(pv) pv.appendChild(d);
      }
    });
  }
  function selectTab(k){
    document.querySelectorAll(".ws-tabs .tab-btn").forEach(function(b){
      b.classList.toggle("active", b.getAttribute("data-tab") === k);
    });
    ["overview","mytasks","files","tasks","notes","links","meetings","members","review"].forEach(function(t){
      var panel = $("wsTab-" + t);
      if(panel) panel.classList.toggle("hidden", t !== k);
    });
    try { localStorage.setItem("tfs-proj-tab", k); } catch(e){}
    try { if(window.__fsmWorkspace && __fsmWorkspace.setCurrentTab) __fsmWorkspace.setCurrentTab(k); } catch(e){}
  }
  function moveInto(node, parent){
    if(node && parent && node.parentNode !== parent) parent.appendChild(node);
  }
  function organiseProject(){
    var pv = $("projectView");
    if(!pv || pv.classList.contains("hidden")) return;
    ensureTabs();
    var ov = $("wsTab-overview"), mt = $("wsTab-mytasks"), rv = $("wsTab-review");
    var room = $("prRoom");
    if(room && ov){
      /* distribute the stacked room cards into tabs */
      var cards = Array.prototype.slice.call(room.querySelectorAll(":scope > .pr-card, :scope > .pr-head"));
      cards.forEach(function(card){
        if(card.classList.contains("pr-head")){ card.style.display = "none"; return; }
        if(card.querySelector("#prPresence")){
          moveInto(card, ov);
        } else if(card.classList.contains("pr-work") ||
           card.querySelector("#prAnnText") || card.querySelector(".pr-ann") ||
           card.querySelector(".pr-activity") || /سجل نشاط|activity log/i.test(card.textContent.slice(0,60))){
          /* declutter: timer/updates/activity collapsed, employee sees
             name + who's here + project meeting + my tasks first */
          if(!card.__wrapped){
            card.__wrapped = 1;
            var det = document.createElement("details"); det.className = "fsm-secondary";
            var sum = document.createElement("summary");
            sum.textContent = card.classList.contains("pr-work")
              ? "⏱ " + L("وقت العمل (بدأ العمل / استراحة / إنهاء)","Work time (start / break / finish)")
              : card.querySelector(".pr-activity")
              ? "🕘 " + L("سجل النشاط","Activity log")
              : "📣 " + L("تحديثات المشروع","Project updates");
            det.appendChild(sum);
            card.parentNode.insertBefore(det, card); det.appendChild(card);
          }
          moveInto(card.parentNode, ov);
        } else if(card.id === "prReview"){
          moveInto(card, rv);
        } else if(card.querySelector("#prAssignForm") || card.querySelector(".pr-task")){
          moveInto(card, mt);
        }
      });
      room.style.display = "none";
    }
    if(ov && !$("fsmMyTasksCard")){
      var mc = document.createElement("div");
      mc.id = "fsmMyTasksCard"; mc.className = "pr-card fsm-mytasks-card";
      mc.innerHTML = '<b>✅ '+L("مهامي في هذا المشروع","My tasks in this project")+'</b>' +
        '<p class="pr-dim">'+L("مهامك ووقتها المرن وتثبيتها للمراجعة — كلها بمكان واحد.","Your tasks, flexible time and submission — all in one place.")+'</p>' +
        '<button class="pill-btn gold" id="fsmGoMyTasks" type="button">'+L("افتح مهامي","Open my tasks")+'</button>';
      ov.appendChild(mc);
      mc.querySelector("#fsmGoMyTasks").addEventListener("click", function(){ selectTab("mytasks"); });
    }
    /* secondary panels collapsed inside Overview / My tasks */
    [["wsTab-notes", ov, "📝", "الملاحظات", "Notes"],
     ["wsTab-links", ov, "🔗", "الروابط", "Links"],
     ["wsTab-tasks", mt, "☑️", "قائمة مهام المشروع", "Project task checklist"]].forEach(function(x){
      var panel = $(x[0]); if(!panel || !x[1]) return;
      if(!panel.__wrapped){
        panel.__wrapped = 1;
        var det = document.createElement("details"); det.className = "fsm-secondary";
        var sum = document.createElement("summary"); det.appendChild(sum);
        panel.parentNode.insertBefore(det, panel); det.appendChild(panel);
        panel.__sum = sum;
      }
      if(panel.__sum) panel.__sum.textContent = x[2] + " " + L(x[3], x[4]);
      panel.classList.remove("hidden");
      moveInto(panel.parentNode, x[1]);
    });
    /* header: status + manager chips + primary actions */
    headerActions();
    /* keep a tab selected */
    var active = document.querySelector(".ws-tabs .tab-btn.active");
    if(!active || active.style.display === "none") selectTab("overview");
    else {
      var k = active.getAttribute("data-tab");
      var panel = $("wsTab-" + k);
      if(panel && panel.classList.contains("hidden")) selectTab(k);
    }
  }
  function headerActions(){
    var head = document.querySelector(".ws-proj-head"); if(!head) return;
    var startBtn = $("wsProjStartBtn");
    if(startBtn){
      var s = startBtn.querySelector("span");
      if(s) s.textContent = L("اجتماع المشروع","Project meeting");
    }
    var chips = $("fsmProjChips");
    if(!chips){
      chips = document.createElement("div"); chips.id = "fsmProjChips"; chips.className = "fsm-proj-chips";
      var meta = $("wsProjMeta");
      if(meta && meta.parentNode) meta.parentNode.insertBefore(chips, meta.nextSibling);
    }
    var p = null;
    try { var w = window.__fsmWorkspace;
      var id = w && w.getOpenProjectId ? w.getOpenProjectId() : "";
      if(id && w.getProject) p = w.getProject(id);
    } catch(e){}
    if(p){
      var mgr = (p.members || []).filter(function(m){ return m.role === "owner" || m.role === "manager"; })[0];
      var status = p.status && p.status !== "active" ? p.status : L("نشط","Active");
      var html = '<span class="fsm-chip">📌 '+L("الحالة:","Status:")+' <b>'+esc(status)+'</b></span>' +
        (mgr ? '<span class="fsm-chip">🧑‍💼 '+L("المدير:","Manager:")+' <b>'+esc(mgr.name || mgr.email)+'</b></span>' : '') +
        '<span class="fsm-chip">👥 '+((p.members||[]).length)+' '+L("في الفريق","in team")+'</span>';
      if(chips.__html !== html){ chips.__html = html; chips.innerHTML = html; }
    }
    /* primary: بدأ العمل (mirrors room work button state) */
    var row = head.querySelector(".row"); if(!row) return;
    var wb = $("fsmWorkBtn");
    if(!wb){
      wb = document.createElement("button");
      wb.id = "fsmWorkBtn"; wb.type = "button"; wb.className = "pill-btn fsm-work-btn";
      row.insertBefore(wb, row.firstChild);
      wb.addEventListener("click", function(){
        var target = $("prWorkStart") || $("prWorkResume") || $("prWorkBreak");
        if(target) target.click();
        else selectTab("overview");
      });
    }
    var label = $("prWorkStart") ? "▶ " + L("بدأ العمل","Start work")
      : $("prWorkResume") ? "▶ " + L("استئناف العمل","Resume work")
      : $("prWorkBreak") ? "☕ " + L("استراحة","Break")
      : "▶ " + L("بدأ العمل","Start work");
    if(wb.textContent !== label) wb.textContent = label;
  }

  setInterval(function(){
    try { wireNav(); meetingChip(); organiseProject(); } catch(e){}
  }, 700);
  window.addEventListener("fsm-lang", function(){
    var chip = $("fsmMeetingKind"); if(chip) chip.__html = "";
    var chips = $("fsmProjChips"); if(chips) chips.__html = "";
  });
  window.__fsmNavOrg = { setDashMode: setDashMode, selectTab: selectTab };
})();
