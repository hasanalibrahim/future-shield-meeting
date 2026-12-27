/* FS-AUTH + FS-ROLES-PLAN 2026-12-22 (Hasan): landing = 3 clear actions,
   clear simple Modern Standard Arabic everywhere, professional SVG icons.
   Roles: المالك (owner, fixed sole) > مسؤول (admin) > عضو (member).
   Plans: مجاني vs احترافي, owner control panel, no payment yet. */
(function(){
  "use strict";
  function $(id){ return document.getElementById(id); }
  function en(){ return document.documentElement.lang === "en"; }
  function L(ar,e){ return en()?e:ar; }
  function esc(s){ return String(s==null?"":s).replace(/[&<>"]/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c];}); }

  var user = null, hasAccounts = true, mode = ""; /* join|new|login */
  var readyResolve; var ready = new Promise(function(r){ readyResolve = r; });

  function roleLabel(u){ return !u ? "" : u.role==="owner" ? L("المالك","Owner") : u.role==="manager" ? L("مسؤول","Admin") : L("عضو","Member"); }
  function isManager(){ return !!(user && (user.role==="owner"||user.role==="manager")); }
  function isOwner(){ return !!(user && user.role==="owner"); }
  /* professional stroke SVG icons, same style as in-meeting toolbar */
  function ic(paths){ return '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+paths+'</svg>'; }
  var IC = {
    key: ic('<circle cx="8" cy="15" r="4.5"/><path d="m11.2 11.8 8.3-8.3"/><path d="M16 7l3 3"/><path d="m13.5 9.5 2.5 2.5"/>'),
    video: ic('<rect x="2.5" y="6" width="13" height="12" rx="3"/><path d="m15.5 10.5 6-3.5v10l-6-3.5"/>'),
    team: ic('<circle cx="9" cy="8.5" r="3.5"/><path d="M3 20c.8-3.4 3.1-5 6-5s5.2 1.6 6 5"/><path d="M16 5.6a3.5 3.5 0 0 1 0 5.8"/><path d="M17.8 15.3c1.7.7 2.8 2.2 3.2 4.7"/>'),
    folder: ic('<path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8A2 2 0 0 1 21 9.5v8A2 2 0 0 1 19 19.5H5A2 2 0 0 1 3 17.5z"/>'),
    cal: ic('<rect x="3.5" y="5" width="17" height="16" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>'),
    gear: ic('<circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.5 5.5l2.1 2.1M16.4 16.4l2.1 2.1M18.5 5.5l-2.1 2.1M7.6 16.4l-2.1 2.1"/>'),
    crown: ic('<path d="m3.5 8 4.5 3.5L12 5l4 6.5L20.5 8l-1.8 10H5.3z"/><path d="M5.5 21h13"/>'),
    up: ic('<path d="M12 19V5"/><path d="m5.5 11.5 6.5-6.5 6.5 6.5"/>')
  };
  var plan = null, myFeatures = null;
  var FEATURES = [
    ['pointer','المؤشر والنقر','Pointer & clicks'],
    ['workspace','مساحات العمل','Workspaces'],
    ['recording','تسجيل الاجتماعات','Meeting recording'],
    ['tasksReview','المهام ومراجعة المسؤول','Tasks & manager review'],
    ['whiteLabel','نسختك الخاصة من النظام','Your own copy (white-label)']
  ];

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
    var up = $("fsUpgradePanel"); if (up) up.style.display = m==="upgrade" ? "" : "none";
    document.querySelectorAll(".fs-act").forEach(function(b){
      b.classList.toggle("fs-act-primary", b.getAttribute("data-mode")===m);
    });
    if (m==="join"){ var c=$("inCode"); if(c && !c.value) c.focus(); else { var n=$("inName"); if(n&&!n.value)n.focus(); } }
    if (m==="new"){ var n2=$("inName"); if(n2&&!n2.value)n2.focus(); }
    if (m==="login"){ var e=$("fsLoginEmail"); if(e) e.focus(); }
  }
  function buildLanding(){
    var card = document.querySelector(".entry-card"); if(!card || $("fsLandingActions")) return;
    var h2 = card.querySelector("h2"); if(h2) h2.textContent = L("ماذا تريد أن تفعل؟","What do you want to do?");
    var hint = card.querySelector(".hint"); if(hint) hint.textContent =
      L("اختر واحدة من ثلاث.","Choose one of three.");
    var box = document.createElement("div"); box.className="fs-landing-actions"; box.id="fsLandingActions";
    box.innerHTML =
      '<button type="button" class="fs-act" data-mode="join"><span class="fs-act-ic">'+IC.key+'</span><span><b>'+L("انضم برمز","Join with a code")+'</b><small>'+L("هل لديك رمز اجتماع؟ ادخل مباشرة إلى ذلك الاجتماع","Have a meeting code? Go straight into that meeting")+'</small></span></button>'+
      '<button type="button" class="fs-act" data-mode="new"><span class="fs-act-ic">'+IC.video+'</span><span><b>'+L("اجتماع جديد","New meeting")+'</b><small>'+L("يُنشأ الرمز تلقائيًا وتدخل مباشرة","Code is created automatically, you enter at once")+'</small></span></button>'+
      '<button type="button" class="fs-act" data-mode="login" id="fsLoginBtn"><span class="fs-act-ic">'+IC.team+'</span><span><b>'+L("تسجيل الدخول للفريق","Team login")+'</b><small>'+L("مساحات العمل والمشاريع والمهام والتسجيلات — للفريق المسجّل فقط","Workspaces, projects, tasks & recordings — registered team only")+'</small></span></button>'+
      '<button type="button" class="fs-upgrade-link" data-mode="upgrade">'+IC.up+'<span>'+L("الترقية والخطط — المجانية والاحترافية","Upgrade & plans — Free and Pro")+'</span></button>';
    var form = $("joinForm");
    card.insertBefore(box, form);
    box.querySelectorAll(".fs-act,.fs-upgrade-link").forEach(function(b){
      b.addEventListener("click", function(){ showMode(b.getAttribute("data-mode")); });
    });
    /* login panel */
    var lp = document.createElement("div"); lp.className="fs-login-panel"; lp.id="fsLoginPanel"; lp.style.display="none";
    lp.innerHTML =
      '<h3 id="fsLoginTitle">'+L("تسجيل الدخول للفريق","Team login")+'</h3>'+
      '<p class="fs-login-sub" id="fsLoginSub">'+L("بالبريد الإلكتروني وكلمة المرور. المالك يرى كل شيء ويتحكم في النظام، والمسؤول يدير الفريق والمشاريع، والعضو يرى مشاريعه ومهامه فقط.","Email + password. Owner sees and controls everything, admin manages team & projects, member sees only their projects & tasks.")+'</p>'+
      '<div id="fsRegNameWrap" style="display:none"><label>'+L("اسم المالك","Owner name")+'</label><input id="fsRegName" type="text" autocomplete="name"></div>'+
      '<label>'+L("البريد الإلكتروني","Email")+'</label><input id="fsLoginEmail" type="email" dir="ltr" style="text-align:left" autocomplete="email">'+
      '<label>'+L("كلمة المرور","Password")+'</label><input id="fsLoginPw" type="password" autocomplete="current-password">'+
      '<div class="fs-login-err" id="fsLoginErr"></div>'+
      '<button type="button" class="join-btn" id="fsLoginSubmit" style="margin-top:14px;width:100%">'+L("تسجيل الدخول","Log in")+'</button>'+
      '<p class="fs-login-note">'+L("تنبيه صريح: الحسابات محفوظة حاليًا على تخزين Railway المؤقت، وقد تختفي عند إعادة النشر حتى نربط قاعدة بيانات خاصة دائمة. لا تعتمد عليها بعد لعمل لا يحتمل الضياع.","Honest note: accounts currently live on temporary Railway storage and may vanish on redeploy until a private database is linked.")+'</p>'+
      '<button type="button" class="fs-upgrade-link" id="fsLoginUpgrade">'+IC.up+'<span>'+L("عرض خطط الترقية","View upgrade plans")+'</span></button>';
    card.insertBefore(lp, form.nextSibling);
    var up = document.createElement("div"); up.className="fs-login-panel fs-upgrade-panel"; up.id="fsUpgradePanel"; up.style.display="none";
    up.innerHTML = upgradeHtml();
    card.insertBefore(up, form.nextSibling);
    var lu = $("fsLoginUpgrade"); if(lu) lu.addEventListener("click", function(){ showMode("upgrade"); });
    $("fsLoginSubmit").addEventListener("click", submitLogin);
    lp.addEventListener("keydown", function(ev){ if(ev.key==="Enter") submitLogin(); });
    /* hide secondary landing clutter: everything else behind login */
    [".privacy-note",".about-link",".device-test"].forEach(function(sel){
      var el = card.querySelector(sel); if(el) el.style.display="none";
    });
    showMode("");
    var formEl = $("joinForm"); if(formEl) formEl.style.display="none";
  }
  function planName(t){ return t==="free" ? L("المجانية","Free") : L("الاحترافية","Pro"); }
  function upgradeHtml(){
    var cur = plan ? plan.tier : "pro";
    function row(ar,e,free,pro){ return '<div class="fs-plan-row"><span>'+L(ar,e)+'</span><span>'+free+'</span><span>'+pro+'</span></div>'; }
    var yes=L("متاح","Included"), no="—";
    return '<h3>'+L("الترقية والخطط","Upgrade & plans")+'</h3>'+
      '<p class="fs-login-sub">'+L("الاجتماع الأساسي مجاني دائمًا: الصوت والصورة ومشاركة الشاشة والمؤشر. الترقية تفتح أدوات العمل للفريق.","Core meetings are always free: audio, video, screen share & pointer. Pro unlocks team work tools.")+
      (plan ? ' '+L("خطتكم الحالية: ","Your current plan: ")+'<b>'+planName(cur)+'</b>' : '')+'</p>'+
      '<div class="fs-plan-grid"><div class="fs-plan-row fs-plan-head"><span></span><span>'+L("المجانية","Free")+'</span><span>'+L("الاحترافية","Pro")+'</span></div>'+
      row("المشاركون في الاجتماع","Participants per meeting","4","10")+
      row("مساحات عمل المشاريع","Project workspaces","5",L("غير محدودة","Unlimited"))+
      row("تسجيل الاجتماعات","Meeting recording",no,yes)+
      row("المهام ومراجعة المسؤول","Tasks & manager review",no,yes)+
      row("حسابات الفريق والأدوار","Team accounts & roles",yes,yes)+
      row("المؤشر والنقر على الشاشة","Pointer & clicks on screen",yes,yes)+
      row("مساحات العمل","Workspaces",yes,yes)+
      row("نسختك الخاصة من النظام بهويتك","Your own copy with your branding",no,yes)+
      row("إذن التحكم بالماوس","Mouse permission / control",L("قريبًا","Soon"),L("قريبًا","Soon"))+'</div>'+
      '<p class="fs-login-sub">'+L("يستطيع المالك أو المسؤول تقييد كل ميزة أو فتحها لكل حساب من لوحة التحكم. الأساسيات مفتوحة في البداية.","The owner or admin can restrict or open each feature per account from the control panel. Basics are open at first.")+'</p>'+
      '<a class="join-btn fs-upgrade-cta" href="mailto:info@thefutureshield.com?subject='+encodeURIComponent(L("طلب ترقية Future Shield Meeting","Future Shield Meeting upgrade request"))+'">'+L("اطلب الترقية","Request upgrade")+'</a>'+
      '<p class="fs-login-note">'+L("لا يوجد دفع داخل البرنامج بعد. أرسل طلب الترقية وسنتواصل معك، ويضبط المالك الخطة والحدود من لوحة التحكم.","No in-app payment yet. Send an upgrade request and we will contact you; the owner sets plan & limits in the control panel.")+'</p>';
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
      if (!r.ok){ loginErr((r.j&&r.j.error)||L("لم يتم تسجيل الدخول. حاول مرة أخرى.","Login failed — try again.")); return; }
      user = r.j.user; window.__fsmAuthUser = user;
      try {
        localStorage.setItem("tfs-identity", JSON.stringify({ name:user.name, email:user.email, room:"" }));
        localStorage.removeItem("tfs-workspace-v1"); /* fresh, role-filtered copy */
        sessionStorage.setItem("fs-open-ws","1");
      } catch(e){}
      location.reload(); /* clean state, then workspace opens */
    }).catch(function(){ loginErr(L("تعذر الوصول إلى الخادم. حاول مرة أخرى.","Could not reach server — try again.")); });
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
      if(sm) sm.textContent = L("أنت مسجّل الدخول بصفة ","Signed in as ") + roleLabel(user) + L(" — اضغط لفتح مساحات العمل"," — tap to open workspaces");
      lb.onclick = function(){ openWorkspace(); };
    }
    buildRail();
    if (isManager()) buildTeamBox();
    if (isOwner()) buildOwnerBox();
    if (user && !isManager()){ ["wsNewProjectBtn","wsEmptyNewBtn"].forEach(function(id){
      var el=$(id); if(el) el.style.display="none"; }); }
  }
  function buildTeamBox(){
    var dash = $("dashboardView"); if(!dash || $("fsTeamBox")) return;
    var box = document.createElement("section"); box.className="fs-team-box"; box.id="fsTeamBox";
    box.innerHTML = '<h3>'+IC.team+' '+L("حسابات الفريق","Team accounts")+' <span class="fs-role-badge">'+esc(roleLabel(user))+'</span></h3>'+
      '<p>'+L("المالك ثابت وهو الوحيد الذي يعيّن المسؤولين. المسؤول يدير الفريق والمشاريع ولا يستطيع حذف المالك أو أن يصبح مالكًا. العضو يرى مشاريعه ومهامه فقط.","The owner is fixed and alone appoints admins. Admins manage team & projects but cannot remove the owner or become owner. Members see only their projects & tasks.")+'</p>'+
      '<div class="fs-team-form">'+
      '<input id="fsNewName" placeholder="'+L("اسم العضو","Member name")+'">'+
      '<input id="fsNewEmail" type="email" dir="ltr" style="text-align:left" placeholder="name@company.com">'+
      '<input id="fsNewPw" type="text" placeholder="'+L("كلمة مرور مؤقتة (8+)","Temporary password (8+)")+'">'+
      '<select id="fsNewRole"><option value="member">'+L("عضو","Member")+'</option>'+(isOwner()?'<option value="manager">'+L("مسؤول","Admin")+'</option>':'')+'</select>'+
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
        if (window.FSM && FSM.showToast) FSM.showToast(L("تم إنشاء حساب ","Account created: ")+r.j.user.name);
      });
    });
    loadTeam();
  }
  function loadTeam(){
    api("/api/auth/users").then(function(r){
      var list = $("fsTeamList"); if(!list || !r.ok) return;
      list.innerHTML = (r.j.users||[]).map(function(u){
        var acts = "";
        if (isOwner() && u.role!=="owner")
          acts = '<button type="button" class="fs-mini-btn" data-role-act="'+esc(u.email)+'" data-to="'+(u.role==="manager"?"member":"manager")+'">'+
            (u.role==="manager"?L("جعله عضوًا","Make member"):L("تعيينه مسؤولًا","Make admin"))+'</button>';
        if (u.role!=="owner" && u.email!==user.email && (isOwner() || u.role==="member"))
          acts += '<button type="button" class="fs-mini-btn danger" data-del-act="'+esc(u.email)+'">'+L("حذف","Delete")+'</button>';
        var featSel = FEATURES.filter(function(f){ return isOwner() || f[0]!=="whiteLabel"; }).map(function(f){
          var v = u.features && typeof u.features[f[0]]==="boolean" ? (u.features[f[0]]?"on":"off") : "inherit";
          return '<label class="fs-feat-sel">'+L(f[1],f[2])+' <select data-feat-user="'+esc(u.email)+'" data-feat-key="'+f[0]+'">'+
            '<option value="inherit"'+(v==="inherit"?" selected":"")+'>'+L("حسب الخطة","Plan default")+'</option>'+
            '<option value="on"'+(v==="on"?" selected":"")+'>'+L("مفتوحة","Open")+'</option>'+
            '<option value="off"'+(v==="off"?" selected":"")+'>'+L("مقيّدة","Restricted")+'</option></select></label>';
        }).join("");
        return '<div class="fs-team-row"><b>'+esc(u.name)+'</b><span dir="ltr">'+esc(u.email)+'</span>'+
          '<span class="fs-role-badge'+(u.role==="member"?" member":"")+'">'+esc(roleLabel(u))+'</span>'+acts+
          '<span class="fs-feat-row">'+featSel+'<span class="fs-feat-sel fs-soon">'+L("التحكم بالماوس: قريبًا","Mouse control: soon")+'</span></span></div>';
      }).join("");
      list.querySelectorAll("[data-role-act]").forEach(function(b){ b.addEventListener("click", function(){
        api("/api/auth/users/role",{email:b.getAttribute("data-role-act"),role:b.getAttribute("data-to")}).then(loadTeam); }); });
      list.querySelectorAll("[data-feat-user]").forEach(function(sel){ sel.addEventListener("change", function(){
        var feats={}; feats[sel.getAttribute("data-feat-key")] = sel.value==="inherit"?null:sel.value==="on";
        api("/api/auth/users/features",{email:sel.getAttribute("data-feat-user"),features:feats}).then(function(r){
          if(!r.ok) alert((r.j&&r.j.error)||L("تعذر الحفظ.","Could not save.")); loadTeam(); });
      }); });
      list.querySelectorAll("[data-del-act]").forEach(function(b){ b.addEventListener("click", function(){
        if(!confirm(L("حذف هذا الحساب نهائيًا؟","Delete this account permanently?"))) return;
        api("/api/auth/users/delete",{email:b.getAttribute("data-del-act")}).then(loadTeam); }); });
    }).catch(function(){});
  }


  /* لوحة تحكم المالك: الخطة والحدود ونظرة عامة على النظام كله */
  function buildOwnerBox(){
    var dash = $("dashboardView"); if(!dash || $("fsOwnerBox")) return;
    var box = document.createElement("section"); box.className="fs-team-box fs-owner-box"; box.id="fsOwnerBox";
    box.innerHTML = '<h3>'+IC.crown+' '+L("لوحة تحكم المالك","Owner control panel")+' <span class="fs-role-badge">'+L("المالك","Owner")+'</span></h3>'+
      '<p>'+L("التحكم الكامل في النظام: الحسابات والأدوار والخطة والحدود والمشاريع والمهام والتسجيلات. خطتكم الحالية احترافية حتى لا يتعطل عمل الفريق، ويمكنك التبديل أو ضبط الحدود بنفسك.","Full control: accounts, roles, plan, limits, projects, tasks & recordings. Your current plan is Pro so team work is never blocked; switch or customise limits yourself.")+'</p>'+
      '<div id="fsOwnerStats" class="fs-owner-stats"></div>'+
      '<div class="fs-team-form">'+
      '<select id="fsPlanTier"><option value="pro">'+L("الخطة الاحترافية","Pro plan")+'</option><option value="free">'+L("الخطة المجانية","Free plan")+'</option></select>'+
      '<label>'+L("حد المشاريع (0 = غير محدود)","Project limit (0 = unlimited)")+'<input id="fsLimProjects" type="number" min="0" max="999"></label>'+
      '<label>'+L("حد المشاركين","Participant limit")+'<input id="fsLimParts" type="number" min="2" max="10"></label>'+
      FEATURES.map(function(f){ return '<label class="fs-check"><input type="checkbox" data-plan-feat="'+f[0]+'"> '+L(f[1],f[2])+'</label>'; }).join("")+
      '<label class="fs-check fs-soon"><input type="checkbox" disabled> '+L("إذن التحكم بالماوس — قريبًا","Mouse permission / control — soon")+'</label>'+
      '<button type="button" class="join-btn" id="fsPlanSave">'+L("حفظ الخطة والحدود","Save plan & limits")+'</button></div>'+
      '<div class="fs-login-err" id="fsPlanErr"></div>';
    var team = $("fsTeamBox");
    if (team && team.nextSibling) dash.insertBefore(box, team.nextSibling);
    else { var nav = dash.querySelector(".app-nav"); if (nav && nav.nextSibling) dash.insertBefore(box, nav.nextSibling); else dash.appendChild(box); }
    function paintPlan(j){
      plan = j.plan;
      $("fsPlanTier").value = j.plan.tier;
      $("fsLimProjects").value = j.plan.limits.projects;
      $("fsLimParts").value = j.plan.limits.participants;
      var feats = (j.plan.limits && j.plan.limits.features) || {};
      box.querySelectorAll("[data-plan-feat]").forEach(function(c){ c.checked = !!feats[c.getAttribute("data-plan-feat")]; });
      var u = j.usage || {};
      $("fsOwnerStats").innerHTML =
        '<span>'+L("الخطة الحالية: ","Current plan: ")+'<b>'+planName(j.plan.tier)+'</b></span>'+
        '<span>'+L("المشاريع: ","Projects: ")+'<b>'+(u.projects||0)+'</b></span>'+
        '<span>'+L("الحسابات: ","Accounts: ")+'<b>'+(u.users||0)+'</b></span>'+
        '<span>'+L("المهام: ","Tasks: ")+'<b>'+(u.tasks||0)+'</b></span>'+
        '<span>'+L("التسجيلات: ","Recordings: ")+'<b>'+(u.recordings||0)+'</b></span>';
    }
    api("/api/plan").then(function(r){ if(r.ok) paintPlan(r.j); });
    $("fsPlanTier").addEventListener("change", function(){
      var free = this.value==="free";
      $("fsLimProjects").value = free?5:0; $("fsLimParts").value = free?4:10;
      box.querySelectorAll("[data-plan-feat]").forEach(function(c){
        var k=c.getAttribute("data-plan-feat");
        c.checked = free ? (k==="pointer"||k==="workspace") : (k!=="whiteLabel");
      });
    });
    $("fsPlanSave").addEventListener("click", function(){
      api("/api/plan",{ tier:$("fsPlanTier").value, limits:{
        projects:Number($("fsLimProjects").value)||0, participants:Number($("fsLimParts").value)||10,
        recording:box.querySelector('[data-plan-feat="recording"]').checked,
        tasksReview:box.querySelector('[data-plan-feat="tasksReview"]').checked,
        features:Object.fromEntries(Array.from(box.querySelectorAll("[data-plan-feat]")).map(function(c){return [c.getAttribute("data-plan-feat"),c.checked];}))
        } }).then(function(r){
        var err=$("fsPlanErr");
        if(!r.ok){ err.textContent=(r.j&&r.j.error)||L("تعذر الحفظ.","Could not save."); err.style.display="block"; return; }
        err.style.display="none"; plan=r.j.plan;
        if (window.FSM && FSM.showToast) FSM.showToast(L("تم حفظ الخطة والحدود.","Plan & limits saved."));
        api("/api/plan").then(function(r2){ if(r2.ok) paintPlan(r2.j); });
      });
    });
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
      '<button type="button" class="fs-rail-btn" data-rail="meeting">'+IC.video+' '+L("الاجتماعات","Meetings")+'</button>'+
      (isManager()?'<button type="button" class="fs-rail-btn" data-rail="recordings">'+IC.video+' '+L("التسجيلات","Recordings")+'</button>':'')+
      '<button type="button" class="fs-rail-btn" data-rail="workspaces">'+IC.folder+' '+L("مساحات العمل","Workspaces")+'</button>'+
      '<div class="fs-rail-sec">'+L("مساحاتي","My workspaces")+'</div><div id="fsRailProjects"></div>'+
      '<button type="button" class="fs-rail-btn" disabled title="'+L("قريبًا","Coming soon")+'">'+IC.cal+' '+L("التقويم — قريبًا","Calendar — soon")+'</button>'+
      '<button type="button" class="fs-rail-btn" data-rail="upgrade">'+IC.up+' '+L("الترقية","Upgrade")+'</button>'+
      '<button type="button" class="fs-rail-btn" data-rail="settings">'+IC.gear+' '+L("الإعدادات","Settings")+'</button>';
    document.body.appendChild(rail);
    rail.querySelectorAll("[data-rail]").forEach(function(b){
      b.addEventListener("click",function(){
        var k=b.getAttribute("data-rail");
        if(k==="meeting"){ var m=$("dashNewMeetingBtn"); if(m)m.click(); }
        else if(k==="recordings"){ openRecordings(); }
        else if(k==="workspaces"){ openWorkspace(); var p=$("dashProjectsBtn"); if(p)p.click(); }
        else if(k==="upgrade"){ var lb2=$("lobbyView"); if(lb2) lb2.scrollIntoView(); showMode("upgrade");
          var up2=$("fsUpgradePanel"); if(up2) up2.scrollIntoView({behavior:"smooth",block:"center"}); }
        else if(k==="settings"){ var sb=$("dashSettingsBtn");
          if(sb) sb.click();
          else if(window.FSM&&FSM.showToast) FSM.showToast(L("الإعدادات من زر الإعدادات في الأعلى","Settings via the settings button above")); }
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
    }).join("") || '<div class="fs-rail-sec">'+L("لا توجد مشاريع بعد","No projects yet")+'</div>';
    if(list.__html!==html){ list.__html=html; list.innerHTML=html;
      list.querySelectorAll("[data-proj]").forEach(function(b){
        b.addEventListener("click",function(){
          var w=window.__fsmWorkspace;
          if(w&&w.openProject){ openWorkspace(); w.openProject(b.getAttribute("data-proj")); }
        });
      });
    }
  }


  /* FS-RECORDINGS-PAGE: top-level التسجيلات for owner/manager */
  function openRecordings(highlightId){
    var old=$("fsRecPanel"); if(old) old.remove();
    var el=document.createElement("div"); el.id="fsRecPanel";
    el.style.cssText="position:fixed;inset:0;z-index:9999;background:rgba(4,10,24,.72);display:flex;align-items:flex-start;justify-content:center;overflow:auto;padding:24px 12px";
    el.innerHTML='<div style="background:#0d1b33;color:#fff;border:1px solid #2b4a7a;border-radius:18px;max-width:860px;width:100%;padding:22px">'+
      '<div style="display:flex;justify-content:space-between;align-items:center"><h2 style="margin:0">🎥 '+L("التسجيلات","Recordings")+'</h2>'+
      '<button type="button" class="mini-btn" id="fsRecClose">✕ '+L("إغلاق","Close")+'</button></div>'+
      '<p style="opacity:.85">'+L("كل تسجيلات الاجتماعات هنا: المستقلة وداخل المشاريع. التسجيل يبدأ من زر «تسجيل» داخل الاجتماع، وبعد الإيقاف يظهر هنا مباشرة.","All meeting recordings here: standalone and in projects. Start with the Record button inside a meeting; after stopping it appears here.")+'</p>'+
      '<div id="fsRecList">'+L("جارٍ التحميل…","Loading…")+'</div></div>';
    document.body.appendChild(el);
    $("fsRecClose").onclick=function(){el.remove();};
    el.addEventListener("click",function(e){ if(e.target===el) el.remove(); });
    fetch("/api/recordings").then(function(r){return r.json();}).then(function(j){
      var box=$("fsRecList"); if(!box) return;
      if(!j||!j.ok){ box.innerHTML='<p>'+esc((j&&j.error)||L("تعذر تحميل التسجيلات.","Could not load recordings."))+'</p>'; return; }
      if(!j.recordings.length){
        box.innerHTML='<div style="text-align:center;padding:28px;border:1px dashed #2b4a7a;border-radius:14px"><b>'+L("لا توجد تسجيلات محفوظة بعد","No saved recordings yet")+'</b><p>'+L("ادخل اجتماعًا واضغط زر «تسجيل» في شريط الأدوات، ثم أوقفه — وسيظهر التسجيل هنا للتشغيل والتنزيل. ملاحظة: يجب تسجيل الدخول للفريق قبل التسجيل حتى يُحفظ.","Join a meeting and press Record in the toolbar, then stop — it will appear here. You must be logged in as team before recording so it can save.")+'</p></div>';
        return;
      }
      box.innerHTML=j.recordings.map(function(r){
        var d=r.createdAt?new Date(r.createdAt).toLocaleString():"";
        var dur=Math.floor((r.durationSec||0)/60)+":"+("0"+((r.durationSec||0)%60)).slice(-2);
        var mb=Math.round((r.size||0)/1024/1024*10)/10;
        return '<div data-rec="'+esc(r.fileId)+'" style="border:1px solid '+(highlightId===r.fileId?"#e8b93e":"#2b4a7a")+';border-radius:14px;padding:14px;margin:12px 0">'+
          '<b>'+esc(r.projectName||"")+'</b> · '+esc(d)+' · '+dur+' · '+mb+' MB'+(r.by?' · '+esc(r.by):"")+
          '<video controls preload="metadata" style="width:100%;max-height:340px;border-radius:12px;margin-top:10px;background:#000" src="'+esc(r.url)+'"></video>'+
          '<div style="margin-top:8px"><a class="mini-btn" href="'+esc(r.url)+'&download=1" download>'+L("تنزيل","Download")+'</a> '+
          '<button type="button" class="mini-btn danger-mini" data-del="'+esc(r.fileId)+'">'+L("حذف","Delete")+'</button></div></div>';
      }).join("");
      box.querySelectorAll("[data-del]").forEach(function(b){ b.onclick=function(){
        if(!confirm(L("حذف هذا التسجيل نهائيًا؟","Delete this recording permanently?"))) return;
        fetch("/api/files/"+encodeURIComponent(b.getAttribute("data-del")),{method:"DELETE"})
          .then(function(){ openRecordings(); });
      };});
      if(highlightId){ var t=box.querySelector('[data-rec="'+highlightId+'"]'); if(t) t.scrollIntoView({behavior:"smooth",block:"center"}); }
    }).catch(function(){ var box=$("fsRecList"); if(box) box.textContent=L("تعذر تحميل التسجيلات.","Could not load recordings."); });
  }
  window.__fsmOpenRecordings=openRecordings;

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
      if (r.ok){ hasAccounts = !!r.j.hasAccounts; user = r.j.user || null; window.__fsmAuthUser = user; plan = r.j.plan || null; myFeatures = r.j.features || null;
        var upEl=$("fsUpgradePanel"); if(upEl) upEl.innerHTML = upgradeHtml(); }
      if (!hasAccounts){
        var t=$("fsLoginTitle"), s=$("fsLoginSub"), w=$("fsRegNameWrap"), btn=$("fsLoginSubmit");
        if(t) t.textContent = L("إنشاء حساب المالك","Create the owner account");
        if(s) s.textContent = L("أول حساب يُنشأ مرة واحدة ويبقى هو المالك الوحيد الثابت. بعد ذلك تنشئ أنت حسابات المسؤولين والأعضاء من داخل مساحات العمل، ويُغلق التسجيل العام.","The first account is created once and stays the sole fixed owner. Then you create admin & member accounts inside workspaces; public registration closes.");
        if(w) w.style.display="";
        if(btn) btn.textContent = L("إنشاء حساب المالك والدخول","Create owner account & enter");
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

  window.FSAuth = { ready:ready, user:function(){ return user; }, isOwner:isOwner, plan:function(){ return plan; }, features:function(){ return myFeatures; },
    isManager:isManager, roleLabel:function(){ return roleLabel(user); },
    openLogin:function(){ showMode("login"); }, openWorkspace:openWorkspace };
})();
