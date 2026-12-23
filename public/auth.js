/* FS-AUTH 2026-12-22 (Hasan): no chaos. Landing = 3 clear actions only:
   انضم برمز | اجتماع جديد | تسجيل الدخول للتيم.
   Guest meeting = name+email. Workspace/settings/projects/recordings are
   behind real email+password login; role badge المدير/عضو everywhere. */
(function(){
  "use strict";
  function $(id){ return document.getElementById(id); }
  function en(){ return document.documentElement.lang === "en"; }
  function L(ar,e){ return en()?e:ar; }
  function esc(s){ return String(s==null?"":s).replace(/[&<>"]/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c];}); }

  var user = null, hasAccounts = true, mode = ""; /* join|new|login */
  var readyResolve; var ready = new Promise(function(r){ readyResolve = r; });

  function roleLabel(u){ return u && (u.role==="owner"||u.role==="manager") ? L("المدير","Manager") : L("عضو","Member"); }
  function isManager(){ return !!(user && (user.role==="owner"||user.role==="manager")); }

  function api(path, body){
    return fetch(path, { method: body?"POST":"GET", credentials:"same-origin",
      headers: body?{"Content-Type":"application/json"}:{},
      body: body?JSON.stringify(body):undefined })
      .then(function(r){ return r.json().then(function(j){ return { ok:r.ok, status:r.status, j:j }; }); });
  }

  /* ---------- landing: 3 actions, one panel at a time ---------- */
  function sections(){
    return { identity:document.querySelector(".entry-identity"),
             start:document.querySelector(".entry-start"),
             join:document.querySelector(".entry-join"),
             ws:document.querySelector(".entry-workspace") };
  }
  function showMode(m){
    mode = m;
    var s = sections();
    var form = $("joinForm");
    if (form) form.style.display = (m==="join"||m==="new") ? "" : "none";
    if (s.identity) s.identity.style.display = "";
    if (s.start) s.start.style.display = m==="new" ? "" : "none";
    if (s.join) s.join.style.display = m==="join" ? "" : "none";
    if (s.ws) s.ws.style.display = "none"; /* workspace is behind login */
    var lp = $("fsLoginPanel"); if (lp) lp.style.display = m==="login" ? "" : "none";
    document.querySelectorAll(".fs-act").forEach(function(b){
      b.classList.toggle("fs-act-primary", b.getAttribute("data-mode")===m);
    });
    if (m==="join"){ var c=$("inCode"); if(c && !c.value) c.focus(); else { var n=$("inName"); if(n&&!n.value)n.focus(); } }
    if (m==="new"){ var n2=$("inName"); if(n2&&!n2.value)n2.focus(); }
    if (m==="login"){ var e=$("fsLoginEmail"); if(e) e.focus(); }
  }
  function buildLanding(){
    var card = document.querySelector(".entry-card"); if(!card || $("fsLandingActions")) return;
    var h2 = card.querySelector("h2"); if(h2) h2.textContent = L("شنو تريد تسوي؟","What do you want to do?");
    var hint = card.querySelector(".hint"); if(hint) hint.textContent =
      L("اختر وحدة من ثلاث — بدون خبصة.","Pick one of three — no clutter.");
    var box = document.createElement("div"); box.className="fs-landing-actions"; box.id="fsLandingActions";
    box.innerHTML =
      '<button type="button" class="fs-act" data-mode="join"><span class="fs-act-ic">🔑</span><span><b>'+L("انضم برمز","Join with a code")+'</b><small>'+L("عندك رمز اجتماع؟ ادخل مباشرة لذاك الاجتماع","Have a meeting code? Go straight into that meeting")+'</small></span></button>'+
      '<button type="button" class="fs-act" data-mode="new"><span class="fs-act-ic">🎥</span><span><b>'+L("اجتماع جديد","New meeting")+'</b><small>'+L("يُنشأ الرمز تلقائيًا وتدخل مباشرة","Code is created automatically, you enter at once")+'</small></span></button>'+
      '<button type="button" class="fs-act" data-mode="login" id="fsLoginBtn"><span class="fs-act-ic">👥</span><span><b>'+L("تسجيل الدخول للتيم","Team login")+'</b><small>'+L("مساحات العمل والمشاريع والمهام والتسجيلات — للتيم المسجّل فقط","Workspaces, projects, tasks & recordings — registered team only")+'</small></span></button>';
    var form = $("joinForm");
    card.insertBefore(box, form);
    box.querySelectorAll(".fs-act").forEach(function(b){
      b.addEventListener("click", function(){ showMode(b.getAttribute("data-mode")); });
    });
    /* login panel */
    var lp = document.createElement("div"); lp.className="fs-login-panel"; lp.id="fsLoginPanel"; lp.style.display="none";
    lp.innerHTML =
      '<h3 id="fsLoginTitle">'+L("تسجيل الدخول للتيم","Team login")+'</h3>'+
      '<p class="fs-login-sub" id="fsLoginSub">'+L("بالبريد وكلمة المرور. المدير يشوف كل المشاريع والمراجعة والتسجيلات، والعضو يشوف مشاريعه ومهامه فقط.","Email + password. Manager sees all projects, review & recordings; member sees only their projects & tasks.")+'</p>'+
      '<div id="fsRegNameWrap" style="display:none"><label>'+L("اسم المدير","Manager name")+'</label><input id="fsRegName" type="text" autocomplete="name"></div>'+
      '<label>'+L("البريد الإلكتروني","Email")+'</label><input id="fsLoginEmail" type="email" dir="ltr" style="text-align:left" autocomplete="email">'+
      '<label>'+L("كلمة المرور","Password")+'</label><input id="fsLoginPw" type="password" autocomplete="current-password">'+
      '<div class="fs-login-err" id="fsLoginErr"></div>'+
      '<button type="button" class="join-btn" id="fsLoginSubmit" style="margin-top:14px;width:100%">'+L("تسجيل الدخول","Log in")+'</button>'+
      '<p class="fs-login-note">'+L("تنبيه صريح: الحسابات محفوظة حاليًا على تخزين Railway المؤقت — ممكن تختفي عند إعادة النشر لحد ما نربط قاعدة بيانات خاصة دائمة. لا تعتمد عليها بعد لشغل ما يتحمّل الضياع.","Honest note: accounts currently live on temporary Railway storage and may vanish on redeploy until a private database is linked.")+'</p>';
    card.insertBefore(lp, form.nextSibling);
    $("fsLoginSubmit").addEventListener("click", submitLogin);
    lp.addEventListener("keydown", function(ev){ if(ev.key==="Enter") submitLogin(); });
    /* hide secondary landing clutter: everything else behind login */
    [".privacy-note",".about-link",".device-test"].forEach(function(sel){
      var el = card.querySelector(sel); if(el) el.style.display="none";
    });
    showMode("");
    var formEl = $("joinForm"); if(formEl) formEl.style.display="none";
  }
  function loginErr(msg){ var e=$("fsLoginErr"); if(e){ e.textContent=msg; e.style.display=msg?"block":"none"; } }
  function submitLogin(){
    var email = ($("fsLoginEmail").value||"").trim(), pw = $("fsLoginPw").value||"";
    loginErr("");
    var path, body;
    if (!hasAccounts){
      path = "/api/auth/register";
      body = { name:($("fsRegName").value||"").trim(), email:email, password:pw };
    } else { path = "/api/auth/login"; body = { email:email, password:pw }; }
    api(path, body).then(function(r){
      if (!r.ok){ loginErr((r.j&&r.j.error)||L("ما صار الدخول — جرّب مرة ثانية.","Login failed — try again.")); return; }
      user = r.j.user; window.__fsmAuthUser = user;
      try {
        localStorage.setItem("tfs-identity", JSON.stringify({ name:user.name, email:user.email, room:"" }));
        localStorage.removeItem("tfs-workspace-v1"); /* fresh, role-filtered copy */
        sessionStorage.setItem("fs-open-ws","1");
      } catch(e){}
      location.reload(); /* clean state, then workspace opens */
    }).catch(function(){ loginErr(L("ما وصلنا للسيرفر — جرّب مرة ثانية.","Could not reach server — try again.")); });
  }

  /* ---------- role badge + team accounts (manager) ---------- */
  function paintUser(){
    var un = $("dashUserName");
    if (un && user){
      un.innerHTML = esc(user.name) + '<span class="fs-role-badge'+(isManager()?"":" member")+'">'+esc(roleLabel(user))+'</span>';
    }
    var lb = $("fsLoginBtn");
    if (lb && user){
      var b = lb.querySelector("b"), sm = lb.querySelector("small");
      if(b) b.textContent = L("مساحات العمل — ","Workspaces — ") + user.name;
      if(sm) sm.textContent = L("أنت داخل كـ","Signed in as ") + roleLabel(user) + L(" — اضغط لفتح مساحات العمل"," — tap to open workspaces");
      lb.onclick = function(){ openWorkspace(); };
    }
    buildRail();
    if (isManager()) buildTeamBox();
    if (user && !isManager()){ ["wsNewProjectBtn","wsEmptyNewBtn"].forEach(function(id){
      var el=$(id); if(el) el.style.display="none"; }); }
  }
  function buildTeamBox(){
    var dash = $("dashboardView"); if(!dash || $("fsTeamBox")) return;
    var box = document.createElement("section"); box.className="fs-team-box"; box.id="fsTeamBox";
    box.innerHTML = '<h3>👥 '+L("حسابات التيم","Team accounts")+' <span class="fs-role-badge">'+L("المدير","Manager")+'</span></h3>'+
      '<p>'+L("أنشئ حساب لكل عضو: العضو يشوف مشاريعه ومهامه فقط، والمسؤول يشوف الكل مثل المدير.","Create an account per member: member sees only their projects/tasks; manager sees everything.")+'</p>'+
      '<div class="fs-team-form">'+
      '<input id="fsNewName" placeholder="'+L("اسم العضو","Member name")+'">'+
      '<input id="fsNewEmail" type="email" dir="ltr" style="text-align:left" placeholder="name@company.com">'+
      '<input id="fsNewPw" type="text" placeholder="'+L("كلمة مرور مؤقتة (8+)","Temporary password (8+)")+'">'+
      '<select id="fsNewRole"><option value="member">'+L("عضو","Member")+'</option><option value="manager">'+L("مسؤول","Manager")+'</option></select>'+
      '<button type="button" class="join-btn" id="fsNewUserBtn">'+L("إنشاء الحساب","Create account")+'</button></div>'+
      '<div class="fs-login-err" id="fsTeamErr"></div><div class="fs-team-list" id="fsTeamList"></div>';
    var nav = dash.querySelector(".app-nav");
    if (nav && nav.nextSibling) dash.insertBefore(box, nav.nextSibling); else dash.appendChild(box);
    $("fsNewUserBtn").addEventListener("click", function(){
      var err = $("fsTeamErr"); err.style.display="none";
      api("/api/auth/users", { name:$("fsNewName").value.trim(), email:$("fsNewEmail").value.trim(),
        password:$("fsNewPw").value, role:$("fsNewRole").value }).then(function(r){
        if(!r.ok){ err.textContent=(r.j&&r.j.error)||"خطأ"; err.style.display="block"; return; }
        $("fsNewName").value=""; $("fsNewEmail").value=""; $("fsNewPw").value="";
        loadTeam();
        if (window.FSM && FSM.showToast) FSM.showToast(L("انفتح حساب ","Account created: ")+r.j.user.name);
      });
    });
    loadTeam();
  }
  function loadTeam(){
    api("/api/auth/users").then(function(r){
      var list = $("fsTeamList"); if(!list || !r.ok) return;
      list.innerHTML = (r.j.users||[]).map(function(u){
        return '<div class="fs-team-row"><b>'+esc(u.name)+'</b><span dir="ltr">'+esc(u.email)+'</span>'+
          '<span class="fs-role-badge'+((u.role==="owner"||u.role==="manager")?"":" member")+'">'+
          esc((u.role==="owner"||u.role==="manager")?L("المدير","Manager"):L("عضو","Member"))+'</span></div>';
      }).join("");
    }).catch(function(){});
  }


  /* Teams-like rail (اجتماعات/مساحات العمل/التقويم لاحقًا/الإعدادات)
     + Slack-like workspace list. Routes to EXISTING places; nothing deleted. */
  function buildRail(){
    if (!user || $("fsRail")) return;
    document.body.classList.add("fs-logged");
    var rail=document.createElement("nav"); rail.className="fs-rail"; rail.id="fsRail";
    rail.setAttribute("aria-label", L("التنقل الرئيسي","Main navigation"));
    rail.innerHTML='<div class="fs-rail-brand">The Future Shield</div>'+
      '<div class="fs-rail-user">'+esc(user.name)+' <span class="fs-role-badge'+(isManager()?"":" member")+'">'+esc(roleLabel(user))+'</span></div>'+
      '<button type="button" class="fs-rail-btn" data-rail="meeting">🎥 '+L("اجتماعات","Meetings")+'</button>'+
      '<button type="button" class="fs-rail-btn" data-rail="workspaces">📂 '+L("مساحات العمل","Workspaces")+'</button>'+
      '<div class="fs-rail-sec">'+L("مساحاتي","My workspaces")+'</div><div id="fsRailProjects"></div>'+
      '<button type="button" class="fs-rail-btn" disabled title="'+L("قريبًا","Coming soon")+'">🗓 '+L("التقويم — قريبًا","Calendar — soon")+'</button>'+
      '<button type="button" class="fs-rail-btn" data-rail="settings">⚙️ '+L("الإعدادات","Settings")+'</button>';
    document.body.appendChild(rail);
    rail.querySelectorAll("[data-rail]").forEach(function(b){
      b.addEventListener("click",function(){
        var k=b.getAttribute("data-rail");
        if(k==="meeting"){ var m=$("dashNewMeetingBtn"); if(m)m.click(); }
        else if(k==="workspaces"){ openWorkspace(); var p=$("dashProjectsBtn"); if(p)p.click(); }
        else if(k==="settings"){ var sb=$("dashSettingsBtn");
          if(sb) sb.click();
          else if(window.FSM&&FSM.showToast) FSM.showToast(L("الإعدادات من زر ⚙️ فوق","Settings via the ⚙️ button above")); }
        paintRail();
      });
    });
    paintRail();
    setInterval(paintRail, 3000);
  }
  function paintRail(){
    var rail=$("fsRail"); if(!rail) return;
    var dash=document.body.getAttribute("data-dash"), screen=document.body.getAttribute("data-screen");
    rail.querySelectorAll("[data-rail]").forEach(function(b){
      var k=b.getAttribute("data-rail");
      b.classList.toggle("active", (k==="meeting"&&dash==="meeting"&&screen==="dashboard")||
        (k==="workspaces"&&(screen==="project"||(dash!=="meeting"&&screen==="dashboard"))));
    });
    var list=$("fsRailProjects"); if(!list) return;
    var projects=[];
    try{ var w=window.__fsmWorkspace; if(w&&w.getData) projects=(w.getData().projects||[]).filter(function(p){return !p.system;}); }catch(e){}
    var html=projects.slice(0,12).map(function(p){
      return '<button type="button" class="fs-rail-btn fs-rail-proj" data-proj="'+esc(p.id)+'">▸ '+esc(p.name)+'</button>';
    }).join("") || '<div class="fs-rail-sec">'+L("لا مشاريع بعد","No projects yet")+'</div>';
    if(list.__html!==html){ list.__html=html; list.innerHTML=html;
      list.querySelectorAll("[data-proj]").forEach(function(b){
        b.addEventListener("click",function(){
          var w=window.__fsmWorkspace;
          if(w&&w.openProject){ openWorkspace(); w.openProject(b.getAttribute("data-proj")); }
        });
      });
    }
  }

  function openWorkspace(){
    if (!user){ showMode("login"); return; }
    try { localStorage.setItem("tfs-identity", JSON.stringify({ name:user.name, email:user.email, room:"" })); } catch(e){}
    if (window.FSM && FSM.showDashboard) FSM.showDashboard();
    paintUser();
  }

  /* gate every workspace entry point */
  document.addEventListener("click", function(ev){
    var t = ev.target;
    var owb = t.closest && t.closest("#openWorkspaceBtn");
    if (owb){ ev.preventDefault(); ev.stopImmediatePropagation(); openWorkspace(); return; }
    var dlb = t.closest && t.closest("#dashLogoutBtn");
    if (dlb && user){
      ev.preventDefault(); ev.stopImmediatePropagation();
      api("/api/auth/logout", {}).then(function(){
        try { localStorage.removeItem("tfs-workspace-v1"); sessionStorage.removeItem("fs-open-ws"); } catch(e){}
        location.reload();
      });
    }
  }, true);

  function init(){
    buildLanding();
    /* join-by-code link: straight to that meeting panel, never bounce home */
    var qs = new URLSearchParams(location.search||"");
    var code = qs.get("room") || qs.get("code") || "";
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem("tfs-identity")||"null"); } catch(e){}
    if (saved && saved.name && $("inName") && !$("inName").value) $("inName").value = saved.name;
    if (saved && saved.email && $("inEmail") && !$("inEmail").value) $("inEmail").value = saved.email;
    if (code && $("inCode")){ $("inCode").value = code.toUpperCase(); showMode("join"); }
    api("/api/auth/status").then(function(r){
      if (r.ok){ hasAccounts = !!r.j.hasAccounts; user = r.j.user || null; window.__fsmAuthUser = user; }
      if (!hasAccounts){
        var t=$("fsLoginTitle"), s=$("fsLoginSub"), w=$("fsRegNameWrap"), btn=$("fsLoginSubmit");
        if(t) t.textContent = L("إنشاء حساب المدير الأول","Create the first manager account");
        if(s) s.textContent = L("أول حساب يصير المدير (أنت). بعدها أنت تنشئ حسابات التيم من داخل مساحات العمل، والتسجيل العام ينغلق.","The first account becomes the manager (you). Then you create team accounts inside workspaces; public registration closes.");
        if(w) w.style.display="";
        if(btn) btn.textContent = L("إنشاء حساب المدير والدخول","Create manager account & enter");
      }
      paintUser();
      var openWs = false;
      try { openWs = sessionStorage.getItem("fs-open-ws")==="1"; if(openWs) sessionStorage.removeItem("fs-open-ws"); } catch(e){}
      if (user && openWs && !code) openWorkspace();
      readyResolve(user);
    }).catch(function(){ readyResolve(null); });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();

  window.FSAuth = { ready:ready, user:function(){ return user; },
    isManager:isManager, roleLabel:function(){ return roleLabel(user); },
    openLogin:function(){ showMode("login"); }, openWorkspace:openWorkspace };
})();
