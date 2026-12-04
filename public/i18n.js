/* FS-UI3-STEP2: language (Arabic / English) + theme (dark / light).
 * No external library, no CDN, no new files beyond this one.
 * - Language: default Arabic. Whole page flips: every static string comes
 *   from DICT below (data-i18n / data-i18n-html / data-i18n-ph attributes),
 *   documentElement lang + dir are set (ar = RTL, en = LTR). Choice persists
 *   in localStorage key "tfs-lang" ("ar" | "en").
 * - Theme: default dark (the existing design). Light inverts the token
 *   palette via [data-theme="light"] in style.css. Choice persists in
 *   localStorage key "tfs-theme" ("dark" | "light"). The OS setting is NOT
 *   followed — the button is the single source of truth (Hasan's ask).
 * - Copy rule (Hasan, Dec 3 2026): plain, natural, clear Modern Standard
 *   Arabic — no slang, no garbled wording. English is plain and simple.
 * - Dynamic strings (toasts, confirms, JS-set labels) use fsmT(key, arabic
 *   fallback) so they translate too; meeting/dynamic keys are filled in
 *   Steps 4–5 as those screens are rebuilt.
 * Icons here are drawn in the same premium language as the icon upgrade:
 * consistent ~1.8px stroke, rounded caps/joins, subtle filled accents.
 */
(function(){
  "use strict";
  var DICT = {
    ar: {
      "brand.sub": "منصة اجتماعات الشركة — Meeting",
      "hero.kicker": "حصريًا لفريق وعملاء The Future Shield",
      "hero.h1": "اجتماعات شركة <span class=\"gold\">The Future Shield</span> — دون حدّ زمني",
      "hero.p": "منصة اجتماعات خاصة بشركتك: شارك شاشتك بوضوح كامل، وأشِر بمؤشرك فيرى زميلك مؤشرك باسمه وفي المكان نفسه بالضبط، وتحدّث مع فريقك بالكاميرا والصوت مباشرة. الدخول سريع: باسمك وبريدك الإلكتروني ورمز الغرفة، دون كلمة مرور ودون تعقيد.",
      "how.title": "كيف يعمل؟",
      "how.sub": "ثلاث خطوات بسيطة، وتبدأ الاجتماع.",
      "how.1t": "سجّل دخولك",
      "how.1d": "اكتب اسمك وبريدك الإلكتروني فقط، دون كلمة مرور.",
      "how.2t": "افتح غرفة أو مساحة عمل",
      "how.2d": "انضم إلى اجتماع برمز الغرفة، أو افتح مساحات العمل وتصفّح مشاريعك.",
      "how.3t": "اجتمع وشارك",
      "how.3d": "اجتمع مع فريقك، وشارك شاشتك، وأشِر وارسم مباشرة، وتحدّث وشارك الملفات — دون حدّ زمني.",
      "feat.title": "مميزات المنصة",
      "feat.1t": "مشاركة شاشة واضحة",
      "feat.1d": "تظهر شاشتك كاملة على المسرح الرئيسي، دون قصّ ودون حدّ زمني.",
      "feat.2t": "مؤشرات بالأسماء",
      "feat.2d": "يظهر مؤشر كل شخص باسمه ولونه لدى الطرف الآخر، في المكان نفسه بالضبط.",
      "feat.3t": "كاميرا وصوت مباشران",
      "feat.3d": "صورة وصوت ينتقلان مباشرة بين المتصفحات، دون وسيط ودون تخزين.",
      "feat.4t": "غرف مشاريع دائمة",
      "feat.4d": "مساحات عمل لكل مشروع: ملفات ومهام وملاحظات وروابط، محفوظة بتاريخها — بعد الدخول.",
      "feat.5t": "دون حدّ زمني",
      "feat.5d": "غرف برموز خاصة لكل اجتماع، تبقى مفتوحة ما دام الفريق داخلها.",
      "entry.title": "الدخول إلى الاجتماع",
      "entry.hint": "سجّل باسمك وبريدك الإلكتروني فقط — ثوانٍ وتدخل. يظهر اسمك داخل الاجتماع وعلى مؤشرك.",
      "entry.name": "الاسم الكامل",
      "entry.namePh": "مثال: حسن محمد",
      "entry.nameErr": "اكتب اسمك حتى يتعرّف عليك الفريق داخل الاجتماع.",
      "entry.email": "البريد الإلكتروني",
      "entry.emailErr": "اكتب بريدًا إلكترونيًا صحيحًا.",
      "entry.code": "رمز الغرفة <span class=\"opt\">— طريقة الدخول الأساسية</span>",
      "entry.codeErr": "اكتب رمز الغرفة، أو أنشئ غرفة جديدة من الزر أدناه.",
      "entry.join": "ادخل الاجتماع",
      "entry.requestBtn": "اطلب الدخول",
      "entry.request": "ليس لديك رمز؟ اطلب الدخول من المضيف",
      "entry.requestBack": "رجوع — لديّ الرمز، أريد الدخول مباشرة",
      "entry.requestHint": "وضع طلب الدخول: اكتب اسمك وبريدك الإلكتروني ورمز الغرفة (أو افتح رابط طلب الدخول الذي أرسله لك المضيف)، واضغط «اطلب الدخول» — تبقى في غرفة الانتظار حتى يوافق عليك المضيف. من لديه الرمز يدخل مباشرة دون انتظار.",
      "entry.create": "+ إنشاء غرفة جديدة برمز خاص",
      "entry.openWs": "افتح مساحات العمل",
      "entry.openWsHint": "دون رمز غرفة — باسمك وبريدك الإلكتروني فقط، تدخل لوحة مشاريعك.",
      "entry.linkQ": "لديك رابط اجتماع؟ ادخل بالرابط (خيار احتياطي)",
      "entry.linkBtn": "استخراج الرمز والدخول",
      "entry.privacy": "الدخول سريع دون كلمة مرور: نستخدم اسمك وبريدك الإلكتروني للتعريف بك داخل الجلسة فقط.",
      "entry.about": "كيف يعمل؟ — شرح الفكرة والكود",
      "entry.testCam": "اختبار الكاميرا قبل الدخول",
      "entry.testCamStop": "إيقاف اختبار الكاميرا",
      "entry.testStatus": "جرّب الكاميرا هنا قبل الدخول: إذا عملت هنا فستعمل داخل الغرفة بالطريقة نفسها. إذا رُفض الإذن أو لم تظهر أي نافذة، فالنافذة المدمجة تمنعها — افتح رابط الأداة في متصفح Chrome مباشرة وحاول مجددًا.",
      "cam.off": "انطفأت كاميرا الاختبار.",
      "cam.unavailable": "الكاميرا غير متاحة في هذه النافذة — المتصفح أو الإطار المدمج يمنعها. افتح رابط الأداة في متصفح Chrome أو Edge بنافذة كاملة وحاول مجددًا.",
      "cam.asking": "جارٍ طلب إذن الكاميرا… اضغط «سماح» في النافذة التي تظهر الآن.",
      "cam.blocked": "تعذّر طلب الكاميرا من هذه النافذة قبل وصوله إلى المتصفح. افتح رابط الأداة في متصفح Chrome مباشرة وحاول مجددًا.",
      "cam.workingHtml": "<strong>الكاميرا تعمل — صورتك ظاهرة أعلاه.</strong> داخل الغرفة اضغط زر «الكاميرا» وستعمل بالطريقة نفسها.",
      "cam.denied": "رُفض إذن الكاميرا، أو منعت النافذة المدمجة ظهور الطلب. افتح رابط الأداة في متصفح Chrome مباشرة، واسمح بالكاميرا من أيقونة القفل بجانب شريط العنوان، ثم حاول مجددًا.",
      "cam.failed": "لم تعمل الكاميرا",
      "cam.unknownErr": "خطأ غير معروف",
      "cam.failedHint": "تأكد أنها ليست مشغولة بتطبيق آخر، أو افتح الرابط في متصفح Chrome وحاول مجددًا.",
      "nav.title": "مساحات العمل",
      "nav.projects": "المشاريع",
      "nav.newMeeting": "اجتماع جديد",
      "nav.logout": "تسجيل الخروج",
      "ws.title": "مساحات العمل / المشاريع",
      "ws.sub": "كل مشروع له غرفته الخاصة: ملفاته ومهامه وملاحظاته وروابطه — محفوظة بتاريخها وتبقى حتى تكمل العمل، ولا تُحذف إلا بيدك.",
      "ws.note": "ملاحظة: الملفات والمشاريع محفوظة على الخادم الحالي — عند إعادة النشر قد تُفقد الملفات المرفوعة إذا لم ننقلها إلى تخزين دائم لاحقًا. بيانات المشاريع (الأسماء والمهام والملاحظات والروابط) محفوظة أيضًا على هذا الجهاز.",
      "ws.searchPh": "ابحث عن مشروع بالاسم أو الوصف…",
      "ws.emptyTitle": "لا توجد مشاريع بعد",
      "ws.emptyText": "أنشئ أول مشروع لفريقك وابدأ بجمع ملفاته ومهامه في مكان واحد.",
      "ws.emptyNew": "+ أنشئ أول مشروع",
      "ws.new": "+ مشروع جديد",
      "ws.formTitle": "مشروع جديد",
      "ws.formName": "اسم المشروع *",
      "ws.formNamePh": "مثال: حملة حلاقين — كانون الأول",
      "ws.formDesc": "وصف مختصر",
      "ws.formDescPh": "ماذا يضم هذا المشروع؟",
      "ws.formColor": "لون المشروع",
      "ws.formSave": "حفظ المشروع",
      "ws.formCancel": "إلغاء",
      "proj.back": "← رجوع للمشاريع",
      "proj.start": "ابدأ اجتماع",
      "proj.searchPh": "ابحث داخل المشروع (ملفات، مهام، ملاحظات، روابط)…",
      "proj.tabFiles": "الملفات",
      "proj.tabTasks": "المهام",
      "proj.tabNotes": "الملاحظات",
      "proj.tabLinks": "الروابط",
      "proj.upload": "إرفاق ملف",
      "proj.filesNote": "حد 10MB لكل ملف، 20 ملفًا و50MB لكل مشروع.",
      "proj.filesEmpty": "لا توجد ملفات بعد — أرفق أول ملف لهذا المشروع.",
      "proj.tasksEmpty": "لا توجد مهام بعد — أضف أول مهمة.",
      "proj.notesEmpty": "لا توجد ملاحظات بعد.",
      "proj.linksEmpty": "لا توجد روابط بعد.",
      "proj.taskTitlePh": "عنوان المهمة *",
      "proj.taskDetailsPh": "تفاصيل (اختياري)",
      "proj.taskAssigneePh": "المسؤول (اختياري)",
      "proj.taskAdd": "أضف مهمة",
      "proj.notePh": "اكتب ملاحظة…",
      "proj.noteAuthorPh": "اسمك (اختياري)",
      "proj.noteAdd": "أضف ملاحظة",
      "proj.linkTitlePh": "عنوان الرابط",
      "proj.linkAdd": "أضف رابط",
      "proj.filterAll": "الكل",
      "proj.filterOpen": "المفتوحة",
      "proj.filterDone": "المكتملة",
      "wait.title": "بانتظار موافقة المضيف…",
      "wait.full": "الغرفة ممتلئة…",
      "wait.text": "أرسلنا طلب دخولك إلى مضيف الغرفة. ابقَ هنا — أول ما يوافق تدخل الاجتماع مباشرة.",
      "wait.cancel": "إلغاء الطلب والرجوع",
      "toggle.toLight": "فاتح",
      "toggle.toDark": "داكن",
      "toggle.lang": "English",
      "room.name": "غرفة اجتماع — فريق Future Shield",
      "room.leave": "مغادرة",
      "room.unlimited": "دون حدّ زمني — Unlimited",
      "meet.emptyTitle": "بانتظار مشاركة الشاشة",
      "meet.emptySub": "شارك شاشتك أو شغّل كاميرتك ليبدأ الاجتماع",
      "meet.shareNow": "شارك شاشتك الآن",
      "meet.camOn": "شغّل الكاميرا"
    },
    en: {
      "brand.sub": "Company meeting platform — Meeting",
      "hero.kicker": "Exclusively for The Future Shield team and clients",
      "hero.h1": "Meetings for <span class=\"gold\">The Future Shield</span> — with no time limit",
      "hero.p": "Your company's private meeting platform: share your screen in full clarity, point with your cursor and your colleague sees it with your name in the exact same spot, and talk with your team by camera and voice, live. Joining is fast: your name, email and room code — no password, no complication.",
      "how.title": "How does it work?",
      "how.sub": "Three simple steps, and your meeting starts.",
      "how.1t": "Sign in",
      "how.1d": "Enter your name and email only — no password.",
      "how.2t": "Open a room or a workspace",
      "how.2d": "Join a meeting with the room code, or open your Workspace and browse your projects.",
      "how.3t": "Meet and share",
      "how.3d": "Meet your team, share your screen, point and draw live, talk and share files — with no time limit.",
      "feat.title": "Platform features",
      "feat.1t": "Clear screen sharing",
      "feat.1d": "Your full screen appears on the main stage, without cropping and without a time limit.",
      "feat.2t": "Named pointers",
      "feat.2d": "Each person's pointer appears with their name and colour on the other side, in the exact same spot.",
      "feat.3t": "Live camera and voice",
      "feat.3d": "Video and audio travel directly between browsers, with no middleman and no storage.",
      "feat.4t": "Permanent project rooms",
      "feat.4d": "A workspace for every project: files, tasks, notes and links, saved with their dates — after signing in.",
      "feat.5t": "No time limit",
      "feat.5d": "Rooms with a private code for every meeting — they stay open as long as the team is inside.",
      "entry.title": "Join the meeting",
      "entry.hint": "Sign in with your name and email only — seconds and you're in. Your name appears inside the meeting and on your pointer.",
      "entry.name": "Full name",
      "entry.namePh": "Example: Hasan Mohammed",
      "entry.nameErr": "Enter your name so the team recognises you inside the meeting.",
      "entry.email": "Email",
      "entry.emailErr": "Enter a valid email address.",
      "entry.code": "Room code <span class=\"opt\">— the main way to join</span>",
      "entry.codeErr": "Enter the room code, or create a new room from the button below.",
      "entry.join": "Join the meeting",
      "entry.requestBtn": "Request entry",
      "entry.request": "No code? Ask the host to let you in",
      "entry.requestBack": "Back — I have the code, let me join directly",
      "entry.requestHint": "Request-entry mode: enter your name, email and room code (or open the entry-request link the host sent you), then press “Request entry” — you stay in the waiting room until the host approves you. Anyone with the code joins directly without waiting.",
      "entry.create": "+ Create a new room with a private code",
      "entry.openWs": "Open Workspaces",
      "entry.openWsHint": "No room code — with your name and email only, you enter your projects dashboard.",
      "entry.linkQ": "Have a meeting link? Join with the link (backup option)",
      "entry.linkBtn": "Extract the code and join",
      "entry.privacy": "Fast sign-in with no password: we use your name and email only to identify you inside the session.",
      "entry.about": "How does it work? — How the idea and the code work",
      "entry.testCam": "Test your camera before joining",
      "entry.testCamStop": "Stop the camera test",
      "entry.testStatus": "Try your camera here before joining: if it works here, it will work inside the room the same way. If permission is denied or no window appears, the embedded window is blocking it — open the tool link directly in Chrome and try again.",
      "cam.off": "The camera test is off.",
      "cam.unavailable": "The camera is not available in this window — the browser or the embedded frame is blocking it. Open the tool link in Chrome or Edge in a full window and try again.",
      "cam.asking": "Asking for camera permission… press “Allow” in the window that appears now.",
      "cam.blocked": "The camera request was blocked by this window before reaching the browser. Open the tool link directly in Chrome and try again.",
      "cam.workingHtml": "<strong>The camera works — your picture is shown above.</strong> Inside the room, press the “Camera” button and it will work the same way.",
      "cam.denied": "Camera permission was denied, or the embedded window blocked the request. Open the tool link directly in Chrome, allow the camera from the lock icon next to the address bar, then try again.",
      "cam.failed": "The camera did not work",
      "cam.unknownErr": "unknown error",
      "cam.failedHint": "Make sure it is not busy in another app, or open the link in Chrome and try again.",
      "nav.title": "Workspaces",
      "nav.projects": "Projects",
      "nav.newMeeting": "New meeting",
      "nav.logout": "Log out",
      "ws.title": "Workspaces / Projects",
      "ws.sub": "Every project has its own room: its files, tasks, notes and links — saved with their dates, kept until you finish the work, and deleted only by your hand.",
      "ws.note": "Note: files and projects are stored on the current server — after a redeploy, uploaded files may be lost until we move them to permanent storage. Project data (names, tasks, notes and links) is also saved on this device.",
      "ws.searchPh": "Search projects by name or description…",
      "ws.emptyTitle": "No projects yet",
      "ws.emptyText": "Create your team's first project and start gathering its files and tasks in one place.",
      "ws.emptyNew": "+ Create your first project",
      "ws.new": "+ New project",
      "ws.formTitle": "New project",
      "ws.formName": "Project name *",
      "ws.formNamePh": "Example: Barbers campaign — December",
      "ws.formDesc": "Short description",
      "ws.formDescPh": "What does this project include?",
      "ws.formColor": "Project colour",
      "ws.formSave": "Save project",
      "ws.formCancel": "Cancel",
      "proj.back": "← Back to projects",
      "proj.start": "Start a meeting",
      "proj.searchPh": "Search inside the project (files, tasks, notes, links)…",
      "proj.tabFiles": "Files",
      "proj.tabTasks": "Tasks",
      "proj.tabNotes": "Notes",
      "proj.tabLinks": "Links",
      "proj.upload": "Attach a file",
      "proj.filesNote": "Limit: 10 MB per file, 20 files and 50 MB per project.",
      "proj.filesEmpty": "No files yet — attach the first file for this project.",
      "proj.tasksEmpty": "No tasks yet — add the first task.",
      "proj.notesEmpty": "No notes yet.",
      "proj.linksEmpty": "No links yet.",
      "proj.taskTitlePh": "Task title *",
      "proj.taskDetailsPh": "Details (optional)",
      "proj.taskAssigneePh": "Assignee (optional)",
      "proj.taskAdd": "Add task",
      "proj.notePh": "Write a note…",
      "proj.noteAuthorPh": "Your name (optional)",
      "proj.noteAdd": "Add note",
      "proj.linkTitlePh": "Link title",
      "proj.linkAdd": "Add link",
      "proj.filterAll": "All",
      "proj.filterOpen": "Open",
      "proj.filterDone": "Completed",
      "wait.title": "Waiting for the host's approval…",
      "wait.full": "The room is full…",
      "wait.text": "We sent your entry request to the room host. Stay here — as soon as they approve, you join the meeting directly.",
      "wait.cancel": "Cancel the request and go back",
      "toggle.toLight": "Light",
      "toggle.toDark": "Dark",
      "toggle.lang": "عربي",
      "room.name": "Meeting room — Future Shield team",
      "room.leave": "Leave",
      "room.unlimited": "No time limit — Unlimited",
      "meet.emptyTitle": "Waiting for a screen share",
      "meet.emptySub": "Share your screen or turn on your camera to start the meeting",
      "meet.shareNow": "Share your screen now",
      "meet.camOn": "Turn on the camera"
    }
  };

  /* Premium icon language (same as the icon upgrade): ~1.8px stroke,
     rounded caps/joins, subtle filled accents. */
  var IC = {
    globe: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.5 2.6 3.9 5.7 3.9 9S14.5 18.4 12 21c-2.5-2.6-3.9-5.7-3.9-9S9.5 5.6 12 3Z"/></svg>',
    sun: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4" fill="currentColor" fill-opacity="0.18"/><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5 5l1.4 1.4M17.6 17.6 19 19M19 5l-1.4 1.4M6.4 17.6 5 19"/></svg>',
    moon: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a7 7 0 0 0 11 11Z" fill="currentColor" fill-opacity="0.14"/><path d="M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a7 7 0 0 0 11 11Z"/></svg>'
  };

  var lang = "ar", theme = "dark";
  function store(k, v){ try { localStorage.setItem(k, v); } catch (e) {} }
  function read(k){ try { return localStorage.getItem(k); } catch (e) { return null; } }
  function t(key, fb){
    var d = DICT[lang] || DICT.ar;
    if (d && d[key] != null) return d[key];
    var a = DICT.ar;
    if (a && a[key] != null) return a[key];
    return (fb != null ? fb : key);
  }
  function applyLang(l){
    if (l !== "ar" && l !== "en") l = "ar";
    lang = l;
    var root = document.documentElement;
    root.setAttribute("lang", l);
    root.setAttribute("dir", l === "en" ? "ltr" : "rtl");
    document.querySelectorAll("[data-i18n]").forEach(function(el){
      var k = el.getAttribute("data-i18n");
      el.textContent = t(k, el.textContent);
    });
    document.querySelectorAll("[data-i18n-html]").forEach(function(el){
      var k = el.getAttribute("data-i18n-html");
      el.innerHTML = t(k, el.innerHTML);
    });
    document.querySelectorAll("[data-i18n-ph]").forEach(function(el){
      var k = el.getAttribute("data-i18n-ph");
      el.setAttribute("placeholder", t(k, el.getAttribute("placeholder") || ""));
    });
    /* Language toggle always shows the OTHER language's name. */
    document.querySelectorAll(".lang-label").forEach(function(el){
      el.textContent = (l === "ar") ? "English" : "عربي";
    });
    document.querySelectorAll(".lang-toggle").forEach(function(el){
      el.setAttribute("aria-label", l === "ar" ? "Switch language to English" : "تغيير اللغة إلى العربية");
    });
    paintThemeChrome();
    store("tfs-lang", l);
  }
  function paintThemeChrome(){
    /* Theme toggle shows the icon + name of the theme you switch TO. */
    var target = (theme === "dark") ? "light" : "dark";
    document.querySelectorAll(".theme-icon").forEach(function(el){
      el.innerHTML = (target === "light") ? IC.sun : IC.moon;
    });
    document.querySelectorAll(".theme-label").forEach(function(el){
      el.textContent = (target === "light") ? t("toggle.toLight") : t("toggle.toDark");
    });
    document.querySelectorAll(".theme-toggle").forEach(function(el){
      el.setAttribute("aria-label", target === "light" ? t("toggle.toLight") : t("toggle.toDark"));
    });
  }
  function applyTheme(th){
    if (th !== "light" && th !== "dark") th = "dark";
    theme = th;
    document.documentElement.setAttribute("data-theme", th);
    var meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) meta.setAttribute("content", th);
    paintThemeChrome();
    store("tfs-theme", th);
  }
  function wire(){
    document.querySelectorAll(".lang-toggle").forEach(function(el){
      el.addEventListener("click", function(){ applyLang(lang === "ar" ? "en" : "ar"); });
    });
    document.querySelectorAll(".theme-toggle").forEach(function(el){
      el.addEventListener("click", function(){ applyTheme(theme === "dark" ? "light" : "dark"); });
    });
  }
  window.fsmT = t;
  window.__fsmI18n = {
    t: t, lang: function(){ return lang; }, theme: function(){ return theme; },
    applyLang: applyLang, applyTheme: applyTheme
  };
  var savedLang = read("tfs-lang");
  if (savedLang === "en" || savedLang === "ar") lang = savedLang;
  var savedTheme = read("tfs-theme");
  if (savedTheme === "light" || savedTheme === "dark") theme = savedTheme;
  if (document.readyState === "loading"){
    document.addEventListener("DOMContentLoaded", function(){ applyLang(lang); applyTheme(theme); wire(); });
  } else {
    applyLang(lang); applyTheme(theme); wire();
  }
})();
