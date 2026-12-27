/* FS-BATCH2-CLEAN-2026-12-03: reviewed and cleaned 2026-12-03 — no changes (file was clean). */
/* Future Shield Meeting — client (vanilla JS, no framework)
 * FS-ARTIFACT-SYNC-2026-12-02 — premium design ported from the Muse preview
 * artifact (build d53dd02c) into the real production repo.
 * Real behaviour: WebSocket signalling to the company's own server
 * (same host, /ws) + peer-to-peer WebRTC media (separate share/cam/mic
 * connections, buffered ICE, want/renegotiate retry). Pointer/chat/draw
 * travel over the room channel (company server + BroadcastChannel between
 * tabs of one browser) — NOT a DataChannel; the landing copy used to claim
 * DataChannel and was corrected in this sync. Drawing and in-browser
 * pointer control are REAL over the room channel in this build; the
 * The "simulate teammate pointer" demo button was removed in FS-UI3-STEP4
 * (no simBtn in the user-facing UI anymore).
 * True OS-mouse control of another computer still needs a desktop app
 * (Phase 2) and is not claimed here.
 */
(function(){
  "use strict";
  var $ = function(id){ return document.getElementById(id); };
  var stage = $("stage"), shareVideo = $("shareVideo"), camVideo = $("camVideo"),
      stageEmpty = $("stageEmpty"), statusLine = $("statusLine"),
      coordChip = $("coordChip"), stageTag = $("stageTag"),
      myPtr = $("myPtr"), matePtr = $("matePtr"), ghostPtr = $("ghostPtr"),
      canvas = $("drawCanvas"), ctx = canvas.getContext("2d");
  /* FS-ZOOM-2026-12-02: the stage's visual layers live inside #stageInner
     and scale together. Pointer math MUST use the inner box divided by
     the current zoom (see stagePos / normToVideo), never the raw stage
     rect, or the pointer drifts off the colleague's screen when zoomed. */
  var stageInner = $("stageInner");
  var stageCard = document.querySelector(".stage-card");
  var stageZoom = 1, ZOOM_MIN = 0.5, ZOOM_MAX = 3, ZOOM_STEP = 0.25;
  /* FS-POPOUT-2026-12-02: companion pop-out window (?popout=1). It joins the
     same room as an invisible observer: no camera/mic/share, no presence
     announcements, never listed for the others — it only receives tracks
     (via 'want' requests) and pointers/draw on the shared screen. The user
     resizes the pop-out like any browser window; its stage has the same
     zoom/theatre controls as the main window. */
  var urlParams = new URLSearchParams(window.location.search || "");
  var isCompanion = urlParams.get("popout") === "1";
  if (isCompanion) document.body.classList.add("popout");
  var companionWantAt = {};
  /* ---------- FS-BELLFIX-2026-12-03 ----------
     Bell fix: unlock audio on the join gesture (iOS Safari keeps a
     lazily-created AudioContext suspended when it is created from a
     server event, not a tap), self-entry chime, test-bell button. */
  /* ---------- FS-BATCH1-2026-12-03 ----------
     Batch 1: join bell (all), waiting room + host, multi-person grid,
     host controls, TURN via /api/config, rate-limit aware join, hand
     raise + reactions, mute-on-entry + mic level.
     Roles seam (design only, no admin built): Owner (TFS) > Company
     Admin/Manager > Host (this batch) > Participant. Host authority is
     centralised here (isHost / sendHostCmd / refreshHostUI) and on the
     server (isHost() + handleHostCmd()) so a future Admin page plugs
     in through host powers, never around them. */
  /* FS-UI3-STEP2: i18n helper — translates via i18n.js when loaded, else
     returns the plain-Arabic fallback. Never throws. */
  function fsmT(k, fb){ try { if (window.fsmT) return window.fsmT(k, fb); } catch (e) {} return fb; }
  function fsmTf(k, fb, vars){ try { if (window.fsmTf) return window.fsmTf(k, fb, vars); } catch (e) {} var s = fsmT(k, fb); if (vars) Object.keys(vars).forEach(function(n){ s = s.split("{" + n + "}").join(String(vars[n] == null ? "" : vars[n])); }); return s; }
  /* FS-UI3-STEP5: coloured avatars — deterministic colour per name, same
     palette as the meeting empty-state and the Workspace cards. */
  var AV_CLASSES = ["av-gold", "av-blue", "av-green", "av-rose", "av-teal", "av-gray"];
  function paintAvatar(node, name){
    if (!node) return;
    AV_CLASSES.forEach(function(c){ node.classList.remove(c); });
    var h = 0, s = String(name || "?");
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    node.classList.add(AV_CLASSES[h % AV_CLASSES.length]);
  }
  var BRAND = window.FS_BRAND || { company: 'The Future Shield', short: 'Future Shield', website: 'https://www.thefutureshield.com/', domain: 'meeting.thefutureshield.com', limits: { maxParticipants: 10 } };
  var MAX_PARTICIPANTS = (BRAND.limits && BRAND.limits.maxParticipants) || 10;
  try { document.title = BRAND.company + ' Meeting'; } catch (e) {}
  try { var _rn = document.querySelector('.room-name'); if (_rn) _rn.textContent = fsmT("top.roomName", "غرفة اجتماع"); } catch (e) {}
  var isHost = false, hostId = "";
  var waitingList = {};           // waiting peer id -> {name, email, full}
  var requestMode = false;        // lobby: request entry (no code) vs direct join
  var pendingJoinRequest = false;
  var configToken = "";
  var iceReady = false, pendingOffers = [];
  var micMuted = false, hostMuted = false, handRaised = false;
  var soundsEnabled = true;
  try { soundsEnabled = localStorage.getItem('tfs-sounds') !== 'off'; } catch (e) {}
  var remotePeers = {};           // sid -> {name, camStream, micStream, tile, videoEl, audioEl, level}
  var shareSources = {};          // sid -> share MediaStream (stage shows the first)
  var localAnalyser = null, localLevelInt = null, lastMutedWarnAt = 0;
  var peerAnalysers = {};         // sid -> {analyser, data}
  /* FS-AUDIO-FIRST-2026-12-27: 4-person real meeting started clear then
     audio chopped. Mesh sends cam/share/mic on separate PCs per peer, so
     uncoordinated video can starve audio. Audio is protected first; video
     caps shrink by participant count and by measured loss/jitter. */
  var audioOnlyMode = false, mediaDegrade = 0, statsPrev = {}, peerQuality = {};
  var poorStreak = 0, goodStreak = 0, audioOnlySuggestedAt = 0, iceRestartAt = {};
  var lastJoinBell = {};
  var audioUnlocked = false;     // FS-BELLFIX: true once resume() ran in a user gesture
  var selfEntryBellPlayed = false; // FS-BELLFIX: self-entry chime, once per entry
  var audioBlockedHintShown = false; // FS-BELLFIX: "browser blocked sound" hint, once per entry

  var user = { name: "", email: "" };
  var roomCode = "";
  var activeProjectId = ""; // FS-BATCH2: project this meeting belongs to ("" = none)
  var meetingReturn = { screen: "landing", projectId: "" };
  var shareStream = null, camStream = null, micStream = null, micOn = false;
  var pointerOn = false, drawOn = false, controlGranted = false, simRunning = false;
  /* In-browser pointer control (real, over the room channel): controlActive
     = I am controlling a colleague; controlGrantedTo = colleague I granted
     control to; controlRequestFrom = colleague asking me; controlTarget =
     colleague I asked. OS-mouse control is NOT part of this — Phase 2. */
  var controlActive = false, controlGrantedTo = "", controlRequestFrom = "", controlTarget = "";
  function syncControlUI(){
    var active = !!(controlGranted || controlActive);
    var chip = $("permStatusChip"), btn = $("revokeBtn"), state = $("permState");
    if (chip){
      chip.textContent = fsmT(active ? "perm.active" : "perm.inactive", active ? "التحكم مفعّل الآن" : "التحكم غير مفعّل");
      chip.classList.toggle("active", active);
    }
    if (btn){
      btn.classList.toggle("hidden", !active);
      btn.disabled = !active;
    }
    if (state && !active){
      state.classList.remove("granted");
      state.textContent = fsmT("perm.off", "أي شخص يطلب التحكم لا يستطيع تحريك الماوس إلا بعد موافقتك من نافذة تأكيد.");
    }
  }
  window.addEventListener("fsm-lang", syncControlUI);
  var drawing = false, lastX = 0, lastY = 0;
  var t0 = null, timerInt = null;
  var testStream = null;

  function say(html){ statusLine.innerHTML = html; }
  /* ---------- FS-BATCH1: bell + toasts ----------
     FS-BELLFIX2-2026-12-03: the bell is a REAL synthesised bell sample
     (inharmonic partials + strike transient, 22050 Hz mono 16-bit WAV,
     generated in Python) embedded below as base64. A separate .wav file
     cannot be pushed: the GitHub connector rejects non-UTF-8 snapshot
     files (verified Dec 3 2026: "snapshot file public/assets/bell-join.wav
     is not UTF-8"). The sample is decoded once into an AudioBuffer and
     played through the SAME unlocked AudioContext. If it is missing or
     fails to decode, bellStrike() synthesises the same bell live with
     WebAudio partials — the bell never fails silently. It rings for
     EVERYONE already inside the room + the host (Hasan's rule), never
     host-only. The companion pop-out stays silent (the main tab rings). */
  var audioCtx = null;
  function ac(){
    if (!audioCtx){ try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return null; } }
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(function(){});
    return audioCtx;
  }
  /* FS-BELLFIX-2026-12-03: unlock audio inside a user gesture. iOS Safari
     only lets an AudioContext move to 'running' when resume() is called
     from a tap/click; a context created from a WebSocket event stays
     'suspended' and its scheduled tones are silent. Call this FIRST in
     every entry gesture handler, before any network/join work. Reuses the
     single audioCtx — never creates a second one. */
  function unlockAudio(){
    var c = ac(); if (!c) return false;
    if (c.state === 'running'){ audioUnlocked = true; return true; }
    try {
      var p = c.resume();
      if (p && p.then) p.then(function(){ audioUnlocked = true; }).catch(function(){});
    } catch (e) {}
    return audioUnlocked;
  }
  function showAudioBlockedHint(){
    if (audioBlockedHintShown || isCompanion) return;
    audioBlockedHintShown = true;
    say(fsmT("mtg.s_audioBlocked", "الصوت محظور من المتصفح — اضغط أي زر داخل الاجتماع مرة واحدة حتى تسمع الجرس."));
    showToast(fsmT("mtg.t_audioBlocked", "الصوت محظور — اضغط أي زر حتى تسمع الجرس"), "waiting");
  }
  /* FS-BELLFIX: any tap before joining also unlocks, so the context is
     already running by the time the first bell fires. One-time listeners. */
  (function unlockOnFirstInteraction(){
    function h(){ unlockAudio(); }
    try {
      document.addEventListener('pointerdown', h, { once: true });
      document.addEventListener('touchstart', h, { once: true, passive: true });
    } catch (e) {
      try { document.addEventListener('pointerdown', h); } catch (e2) {}
    }
  })();
  /* FS-BELLFIX2: bell partials — ratios/gains/decays of a real bell.
     Same numbers the embedded WAVs were synthesised from, so the live
     synthesis fallback sounds identical to the file. */
  var BELL_PARTIALS = [[1.00, 1.00, 2.2], [2.02, 0.55, 1.4], [2.94, 0.32, 0.9], [4.20, 0.18, 0.6], [5.43, 0.10, 0.4]];
  /* bell-join.wav (embedded base64): ding 880 Hz + dong 659 Hz at +0.35 s, 2.8 s, 22050 Hz mono 16-bit. */
  var BELL_JOIN_B64 =
    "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";
  /* bell-leave.wav (embedded base64): single soft strike 523 Hz, 1.8 s, 22050 Hz mono 16-bit. */
  var BELL_LEAVE_B64 =
    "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" +
    "bv8p//b+0v67/q7+pv6k/qj+sv7C/tn+9f4V/zf/Wf94/5X/rv/D/9j/7P8BABsAOgBeAIcAtgDrACMBXAGSAb0B1gHZAcEBjgFEAeoAhwAlAMr/e/85/wf/" +
    "5P7O/sP+wv7I/tT+4/71/gj/G/8u/0D/Uv9l/3r/kf+s/8n/5/8FACIAPwBeAIAAqQDYAA0BQwF0AZoBrwGvAZgBawErAd4AiAAvANv/jf9L/xf/8v7d/tb+" +
    "2/7p/v3+Ev8m/zX/P/9E/0j/Tv9Z/2v/gv+f/77/3v/8/xkAOABZAH8AqADVAAMBLwFUAW8BfgF8AWkBRgETAdMAiQA7AOz/of9e/yj/Av/v/uz+9/4L/yP/" +
    "Of9J/1P/Vv9W/1b/Wf9g/2z/fv+T/63/yv/q/wwAMQBZAIIArADUAPkAGQEzAUQBTAFJATsBIQH5AMYAhwBAAPf/r/9w/z7/Hf8N/wz/F/8p/zz/T/9d/2f/" +
    "bf9v/2//bv9v/3L/ev+I/5z/uP/a/wAAKwBYAIQArADPAOsAAgESARwBIQEeARQB/gDdALAAeAA6APv/vv+J/2D/Qv8y/y3/Mf89/03/Xv9u/3v/hP+I/4f/" +
    "g/9+/3r/e/+C/5L/rP/P//r/JgBUAH4AogDAANcA6QD3AP8AAQH8AO4A1wC3AJAAYgAxAAAA0v+n/4P/Z/9V/0v/S/9S/17/bv9//47/mP+d/5z/lf+M/4T/" +
    "gf+G/5T/rf/O//T/HABFAGwAjgCsAMUA1wDiAOYA4wDYAMYArgCRAHEATgApAAUA4v/B/6L/if92/2n/Zf9p/3T/gv+S/5//p/+q/6f/oP+Y/5L/kf+W/6H/" +
    "tP/N/+z/DgAzAFgAegCZALEAwgDLAMsAwwC0AKEAigBwAFcAPAAiAAcA7f/T/7r/pP+T/4n/hf+I/4//mf+i/6r/r/+x/7D/rf+q/6f/pv+o/7D/vP/P/+f/" +
    "AwAkAEUAZgCDAJkAqACuAKsAoQCSAIAAbABXAEMALgAZAAQA8P/d/8v/vf+y/6v/qP+n/6n/rP+w/7T/t/+6/7z/vP+7/7r/uv+7/7//x//U/+f///8ZADYA" +
    "UQBpAHsAhgCKAIcAgAB0AGUAVQBDADEAHwAOAP//8v/m/9z/1P/O/8n/xf/C/8D/wP/A/8L/xP/H/8n/y//L/8v/y//L/87/1f/f/+3///8SACYAOQBKAFcA" +
    "YABkAGQAXwBXAEsAPgAvACAAEgAGAP3/9f/v/+r/5v/j/+D/3P/Z/9f/1f/U/9X/1v/X/9n/2v/a/9r/2//d/+D/5f/t//b/AAALABYAIgAsADUAOwA/AD8A" +
    "PAA3AC8AJQAbABIACQACAP3/+f/3//X/8//y//D/7//t/+z/6//q/+r/6v/q/+r/6v/r/+z/7f/v//L/9f/4//z/AAAEAAkADQARABUAFwAYABgAFgAUABAA" +
    "DQAJAAUAAgAAAAAA///+//7//f/9//3//f/+//7//v/+//7//v//////AAA=";
  var bellBuffers = { join: null, leave: null };
  var bellDecodeStarted = false;
  function b64ToArrayBuffer(b64){
    var bin = atob(b64), len = bin.length, bytes = new Uint8Array(len);
    for (var i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  }
  function decodeOneBell(c, b64, key){
    var ab;
    try { ab = b64ToArrayBuffer(b64); } catch (e) { return; }
    function ok(buf){ bellBuffers[key] = buf; }
    function err(){ bellBuffers[key] = null; }
    try {
      var p = c.decodeAudioData(ab, ok, err);
      if (p && p.then) p.then(ok, err);
    } catch (e) { err(); }
  }
  function ensureBellBuffers(c){
    if (bellDecodeStarted) return;
    bellDecodeStarted = true;
    decodeOneBell(c, BELL_JOIN_B64, 'join');
    decodeOneBell(c, BELL_LEAVE_B64, 'leave');
  }
  function playBellBuffer(c, key, when, vol){
    var buf = bellBuffers[key];
    if (!buf) return false;
    try {
      var s = c.createBufferSource(); s.buffer = buf;
      var g = c.createGain(); g.gain.value = vol;
      s.connect(g); g.connect(c.destination);
      s.start(when);
      return true;
    } catch (e) { return false; }
  }
  /* FS-BELLFIX2: live synthesis fallback — the same bell as the WAVs,
     built from inharmonic partials with a short metallic strike
     transient. Used only if the embedded sample failed to decode. */
  function bellStrike(c, base, when, vol){
    var i, pr, o, g;
    for (i = 0; i < BELL_PARTIALS.length; i++){
      pr = BELL_PARTIALS[i];
      o = c.createOscillator(); g = c.createGain();
      o.type = 'sine'; o.frequency.value = base * pr[0];
      g.gain.setValueAtTime(0.0001, when);
      g.gain.exponentialRampToValueAtTime(vol * pr[1], when + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, when + pr[2]);
      o.connect(g); g.connect(c.destination);
      o.start(when); o.stop(when + pr[2] + 0.1);
    }
    var o2 = c.createOscillator(), g2 = c.createGain();
    o2.type = 'sine'; o2.frequency.value = 5200;
    g2.gain.setValueAtTime(vol * 0.10, when);
    g2.gain.exponentialRampToValueAtTime(0.0001, when + 0.03);
    o2.connect(g2); g2.connect(c.destination);
    o2.start(when); o2.stop(when + 0.05);
  }
  function playBell(kind){
    if (!soundsEnabled || isCompanion) return;
    var c = ac(); if (!c) return;
    /* FS-BELLFIX: if the context is still suspended, try to resume and
       schedule the bell anyway (currentTime is frozen while suspended,
       so it plays the moment resume lands). If it is STILL suspended
       shortly after, say so once instead of ringing silently. */
    if (c.state === 'suspended'){
      try { var _rp = c.resume(); if (_rp && _rp.then) _rp.then(function(){ audioUnlocked = true; }).catch(function(){}); } catch (e) {}
      setTimeout(function(){ var cc = audioCtx; if (cc && cc.state === 'suspended') showAudioBlockedHint(); }, 800);
    }
    ensureBellBuffers(c);
    var t = c.currentTime + 0.02;
    if (kind === 'join'){
      if (!playBellBuffer(c, 'join', t, 0.9)){ bellStrike(c, 880, t, 0.22); bellStrike(c, 659.25, t + 0.35, 0.20); }
    }
    else if (kind === 'leave'){
      if (!playBellBuffer(c, 'leave', t, 0.9)){ bellStrike(c, 523.25, t, 0.16); }
    }
    else if (kind === 'waiting'){
      var okW = playBellBuffer(c, 'leave', t, 0.5);
      playBellBuffer(c, 'leave', t + 0.30, 0.5);
      if (!okW){ bellStrike(c, 880, t, 0.14); bellStrike(c, 880, t + 0.30, 0.14); }
    }
  }
  function playJoinBell(name){
    var now = Date.now();
    if (now - (lastJoinBell[name] || 0) < 3000) return; // same person over 2 transports: ring once
    lastJoinBell[name] = now;
    playBell('join');
  }
  function showToast(text, kind){
    var box = $('toasts'); if (!box) return;
    var d = document.createElement('div');
    d.className = 'toast' + (kind ? ' ' + kind : '');
    d.textContent = text;
    box.appendChild(d);
    setTimeout(function(){ d.remove(); }, 5000);
  }
  function showLobbyNotice(msg){
    var el = $('testStatus');
    if (el) el.textContent = msg;
  }
  /* Any string that came from another participant (their display name above
     all) must be escaped before it goes anywhere near innerHTML. */
  function esc(s){
    return String(s == null ? "" : s).replace(/[&<>"']/g, function(c){
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  /* FS-BATCH2: human file size (Arabic UI): 850 B, 2.4 MB ... */
  function fmtFileSize(n){
    n = Number(n) || 0;
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1).replace(/\.0$/, "") + " KB";
    return (n / (1024 * 1024)).toFixed(1).replace(/\.0$/, "") + " MB";
  }
  /* FS-BATCH2: tiny inline SVG icons used where an emoji used to sit in
     functional UI (tile mic state). Reactions keep their emoji (content). */
  var MIC_SVG_ON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg>';
  var MIC_SVG_OFF = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="2" x2="22" y1="2" y2="22"/><path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2"/><path d="M5 10v2a7 7 0 0 0 12 5"/><path d="M15 9.34V5a3 3 0 0 0-5.68-1.33"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12"/><line x1="12" x2="12" y1="19" y2="22"/></svg>';

  /* ---------- media state + visible failure alerts ---------- */
  var lastMediaAction = "";
  var inFrame = false;
  try { inFrame = window.self !== window.top; } catch(e){ inFrame = true; }

  function updateAloneCard(){
    var alone = $("aloneCard"); if (!alone) return;
    var hasPeers = Object.keys(peers || {}).length > 0;
    alone.classList.toggle("show", !hasPeers && !!shareStream);
  }
  function updateMediaState(){
    var live = !!(shareStream || camStream || remoteShareStream || Object.keys(remotePeers).length);
    $("liveBadge").classList.toggle("hidden", !live); var _lb2=$("liveBadge2"); if(_lb2)_lb2.classList.toggle("hidden", !live);
    $("sessionDot").classList.toggle("idle", !live);
    /* The stage shows ONLY a colleague's shared screen, big and complete.
       Cameras and my own share preview live in their own named tiles in the
       filmstrip below — never overlaid on the shared screen, never shown
       twice, and a tile vanishes completely when its stream stops. */
    stageEmpty.style.display = (!remoteShareStream && !shareStream) ? "flex" : "none";
    var _sc = document.querySelector(".stage-card");
    if (_sc){ _sc.classList.toggle("share-live", !!(remoteShareStream || shareStream)); _sc.classList.toggle("pre-share", !(remoteShareStream || shareStream)); }
    var _tb = $("toolbar"); if (_tb) _tb.classList.toggle("share-live", !!(remoteShareStream || shareStream));
    var _ess = $("emptySelfState");
    if (_ess) _ess.textContent = camStream ? fsmT("mtg.emptySelfCamOn", "كاميرتك تعمل — صورتك ظاهرة في الشريط أسفل الشاشة.") : fsmT("mtg.emptySelfCamOff", "كاميرتك مغلقة الآن.");
    updateAloneCard();
    /* Layout fix (FS-ZOOM-2026-12-02): the "you are sharing" overlay lives
       inside the stage but must NEVER cover a colleague's share — it is
       hidden the moment any remote share appears, and it has
       pointer-events:none in CSS as a second guard. */
    $("stageMine").style.display = (!remoteShareStream && shareStream) ? "flex" : "none";
    $("tileMyShare").classList.toggle("on", !!shareStream);
    $("tileMyCam").classList.toggle("on", !!camStream);
    $("filmstrip").classList.toggle("show", !!(shareStream || camStream || Object.keys(remotePeers).length));
    /* Zoom toolbar: only while a colleague's share is live (the viewer is
       the one who needs it — the sharer zooms his own screen in his app). */
    var zt = $("zoomToolbar");
    if (zt) zt.classList.toggle("show", !!remoteShareStream);
    var xb = $("expandStageBtn");
    if (xb) xb.classList.toggle("show", !!(remoteShareStream || shareStream));
    var _ph = $("ptrHint"); if (_ph) _ph.classList.toggle("hidden", !remoteShareStream);
    updatePresenterPanel();
    layoutPointers();
  }

  /* FS-OFFICE-2026-12-19: every camera/share tile can be enlarged with
     its button or resized by dragging its corner. Size is a personal
     view preference only; it never changes anyone else's layout. */
  function tileSizeKey(el){ return "tfs-tile-size-" + (el.id || el.dataset.sid || "tile"); }
  function applyTileSize(el,w,h){
    w=Math.max(88,Math.min(380,Math.round(w))); h=Math.max(60,Math.min(280,Math.round(h)));
    el.style.width=w+"px"; el.style.height=h+"px"; el.style.minHeight=h+"px";
    try{ localStorage.setItem(tileSizeKey(el), JSON.stringify({w:w,h:h})); }catch(e){}
  }
  function initTileResize(el){
    if(!el || el.dataset.resizeReady) return; el.dataset.resizeReady="1";
    try{ var saved=JSON.parse(localStorage.getItem(tileSizeKey(el))||"null"); if(saved&&saved.w) applyTileSize(el,saved.w,saved.h); }catch(e){}
    var btn=el.querySelector(".tile-size-btn"), handle=el.querySelector(".tile-resize");
    if(btn) btn.addEventListener("click",function(ev){
      ev.preventDefault(); ev.stopPropagation();
      var r=el.getBoundingClientRect(), large=el.classList.toggle("tile-large");
      if(large){ el.dataset.prevW=Math.round(r.width); el.dataset.prevH=Math.round(r.height); applyTileSize(el,Math.min(360,r.width*1.7),Math.min(250,r.height*1.7)); }
      else applyTileSize(el,Number(el.dataset.prevW)||168,Number(el.dataset.prevH)||104);
    });
    if(handle) handle.addEventListener("pointerdown",function(ev){
      ev.preventDefault(); ev.stopPropagation();
      var sx=ev.clientX, sy=ev.clientY, r=el.getBoundingClientRect(), sw=r.width, sh=r.height;
      var rtl=document.documentElement.dir==="rtl";
      function move(e){ applyTileSize(el,sw+(rtl?sx-e.clientX:e.clientX-sx),sh+(e.clientY-sy)); }
      function up(){ document.removeEventListener("pointermove",move); document.removeEventListener("pointerup",up); }
      document.addEventListener("pointermove",move); document.addEventListener("pointerup",up);
    });
  }
  document.querySelectorAll(".filmstrip .tile").forEach(initTileResize);

  /* ---------- presenter mini-view (FS-ZOOM-2026-12-02) ----------
     Sharer-only floating panel: live preview of what I share (second
     <video> fed by the SAME shareStream — no extra capture), my camera
     thumbnail, who is in the room, stop / PiP / collapse. It hides
     completely the moment sharing stops. */
  function updatePresenterPanel(){
    var panel = $("presenterPanel");
    if (!panel) return;
    var sharing = !!shareStream;
    panel.classList.toggle("hidden", !sharing);
    if (!sharing){
      panel.style.left = ""; panel.style.top = ""; panel.style.right = ""; panel.style.bottom = "";
      var pv = $("presenterShareVideo"); if (pv) pv.srcObject = null;
      var pc = $("presenterCamVideo"); if (pc) pc.srcObject = null;
      return;
    }
    var sv = $("presenterShareVideo");
    if (sv && sv.srcObject !== shareStream){
      sv.srcObject = shareStream;
      var sp = sv.play(); if (sp && sp.catch) sp.catch(function(){});
    }
    var cv2 = $("presenterCamVideo");
    if (cv2){
      cv2.srcObject = camStream || null;
      cv2.classList.toggle("on", !!camStream);
      if (camStream){ var cp2 = cv2.play(); if (cp2 && cp2.catch) cp2.catch(function(){}); }
    }
    updatePresenterChips();
  }
  function updatePresenterChips(){
    var countEl = $("presenterCount"), chipsEl = $("presenterChips");
    if (!countEl || !chipsEl) return;
    var ids = Object.keys(peers);
    countEl.textContent = fsmTf("presenter.count", "في الغرفة: " + (1 + ids.length), { total: 1 + ids.length });
    chipsEl.innerHTML = "";
    function chip(name, id, stream){
      var c = document.createElement("span"); c.className = "p-chip";
      if (stream){
        var v = document.createElement("video");
        v.className = "p-chip-video"; v.autoplay = true; v.playsInline = true; v.muted = true;
        v.srcObject = stream;
        var vp = v.play(); if (vp && vp.catch) vp.catch(function(){});
        c.appendChild(v);
      } else {
        var av = document.createElement("span");
        av.className = "avatar " + peerColor(id || clientId);
        av.textContent = (name || "؟").trim().charAt(0) || "؟";
        c.appendChild(av);
      }
      var t = document.createElement("span"); t.className = "p-chip-name"; t.textContent = name || "مشارك";
      c.appendChild(t);
      chipsEl.appendChild(c);
    }
    chip(user.name || "أنت", clientId, camStream);
    ids.forEach(function(id){
      var tile = tileFor(id);
      chip((peers[id] && peers[id].name) || "مشارك", id, tile && tile.camStream ? tile.camStream : null);
    });
  }
  function showMediaAlert(action, title, text){
    lastMediaAction = action;
    $("mediaAlertTitle").textContent = title;
    $("mediaAlertText").textContent = text;
    $("mediaAlert").classList.add("show");
  }
  function hideMediaAlert(){ $("mediaAlert").classList.remove("show"); }
  function failAlert(action, title, text){
    showMediaAlert(action, title, text);
    say("<strong>" + title + ".</strong> " + text);
  }
  $("mediaAlertClose").addEventListener("click", hideMediaAlert);
  $("mediaAlertRetry").addEventListener("click", function(){
    hideMediaAlert();
    if (lastMediaAction === "share") startShare();
    else if (lastMediaAction === "cam") startCamera();
    else if (lastMediaAction === "mic") startMic();
  });
  function mediaFail(action, kind, err){
    var name = err && err.name ? err.name : "";
    var msg = err && err.message ? String(err.message) : "";
    var title, text;
    if (!window.isSecureContext || !navigator.mediaDevices){
      title = kind + " غير متاحة هنا";
      text = "افتح رابط الاجتماع في Chrome أو Edge وحاول مرة أخرى.";
    } else if (inFrame && (name === "NotAllowedError" || name === "SecurityError" || /permission|policy|denied|frame/i.test(msg))){
      title = "لم يُسمح بـ" + kind;
      text = "افتح رابط الاجتماع في Chrome أو Edge، واسمح بالإذن من أيقونة القفل بجانب شريط العنوان، ثم حاول مرة أخرى.";
    } else if (name === "NotAllowedError"){
      title = "لم يُسمح بـ" + kind;
      text = "إذا أغلقت نافذة الاختيار بالخطأ، اضغط «حاول مرة ثانية» واختر من جديد. وإذا لم تظهر أي نافذة، اسمح بالإذن من أيقونة القفل بجانب شريط العنوان ثم حاول مرة أخرى.";
    } else if (name === "NotFoundError" || name === "OverconstrainedError"){
      title = "لم نجد " + kind + " على هذا الجهاز";
      text = "تأكد أن الجهاز موصول وغير محجوب، ثم اضغط «حاول مرة ثانية».";
    } else if (name === "NotReadableError" || name === "AbortError"){
      title = kind + " مشغولة بتطبيق آخر";
      text = "أغلق التطبيقات التي تستخدمها حاليًا، ثم اضغط «حاول مرة ثانية».";
    } else {
      title = "تعذر تشغيل " + kind;
      text = "حاول مرة أخرى. إذا استمرت المشكلة، افتح رابط الاجتماع في Chrome أو Edge.";
    }
    failAlert(action, title, text);
  }

  /* ---------- room code: one canonical form so the same code = same room ---------- */
  function normalizeCode(raw){
    if (!raw) return "";
    /* Arabic-Indic digits (٠١٢٣…) typed on Arabic keyboards must map to the
       same Latin digits, or the "same" code keys a different room. */
    var s = String(raw).replace(/[٠-٩]/g, function(c){ return String("٠١٢٣٤٥٦٧٨٩".indexOf(c)); })
                       .replace(/[۰-۹]/g, function(c){ return String("۰۱۲۳۴۵۶۷۸۹".indexOf(c)); });
    s = s.toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (!s) return "";
    var digits = s.replace(/^FS/, "");
    if (/^[A-Z0-9]{4,}$/.test(digits)) return "FS-" + digits;
    return s;
  }
    function genCode(){
    /* FS-BATCH1: 8 chars, no ambiguous 0/O/1/I — 2.8 trillion combos
       instead of 900k for 6 digits. Old 6-digit codes still work. */
    var chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    var s = "";
    for (var i = 0; i < 8; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
    return "FS-" + s;
  }
  /* If the link itself carries a room code (?room=FS-…, ?code=…, or #FS-…), lock onto
     that exact room instead of leaving the field empty / different on each device. */
  (function prefillFromLink(){
    try {
      var qs = new URLSearchParams(window.location.search || "");
      var fromLink = qs.get("room") || qs.get("code") || "";
      if (!fromLink && window.location.hash){
        var hm = window.location.hash.match(/FS[-\s]?[0-9٠-٩۰-۹]{4,}/i);
        if (hm) fromLink = hm[0];
      }
      var norm = normalizeCode(fromLink);
      if (norm){
        $("inCode").value = norm;
      }
      /* A "request entry" link (?room=…&request=1) opens the lobby in
         request mode: the code addresses the room, the host still approves. */
      if (qs.get("request") === "1"){
        setTimeout(function(){ if (!requestMode) $("requestEntryBtn").click(); }, 0);
      }
    } catch(e){}
  })();

  /* ---------- live room sync: same link + same code = same room, on any device ----------
     Two transports carry the exact same messages, keyed by the normalized room code:
     1) The company's own meeting server (cross-device): the code itself is
        the room key — every entrant joins the same server-side room, so the
        same code always lands in the same room, with no host role at all.
        Media rides WebRTC mesh connections signaled over that server.
     2) BroadcastChannel (same browser): tabs/windows on one device sync
        instantly too. Messages are deduped by clientId/message id, so a
        member reached over both transports still appears once. */
  var clientId = "c" + Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
  var bc = null, peers = {}, heartbeatInt = null, pruneInt = null, lastPtrSent = 0, lastDrawSent = 0, shareWaitInt = null;
  var PEER_COLORS = ["blue", "green", "rose", "teal", "gray", ""];
  /* A stable profile color per person, from their client id — the same
     color in the participants list, on their camera tile, and every visit. */
  function peerColor(id){
    var h = 0; id = String(id || "");
    for (var i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
    return PEER_COLORS[h % PEER_COLORS.length];
  }
  var remoteShareStream = null, remoteCamStream = null, seenChat = {}, seenDraw = {};
  var meshActive = false;
  var sigConns = {}, remoteSrc = { share: "", cam: "", mic: "" };
  /* Signaling reliability state. ICE candidates used to be dropped silently
     when they arrived before the peer connection existed or before its
     remote description was set — the room channel (pointer/chat) kept
     working, but the screen-share connection never completed and the
     receiver sat on the waiting screen forever. Candidates are now buffered
     per connection and flushed the moment the remote description lands, and
     a receiver that sees "sharing" announced but no frames asks the sender
     to re-push the stream (the "want" message) instead of waiting forever. */
  var iceBuf = {}, outStreams = {}, wantLog = {};
  var shareWaitSince = 0, shareWaitPeer = "";
  function flushIce(key, pc){
    var q = iceBuf[key];
    if (!q || !pc) return;
    iceBuf[key] = [];
    q.forEach(function(c){
      try { pc.addIceCandidate(new RTCIceCandidate(c)).catch(function(){}); } catch(e){}
    });
  }
  function addIce(key, cand){
    var pc = sigConns[key];
    if (pc && pc.remoteDescription){
      try { pc.addIceCandidate(new RTCIceCandidate(cand)).catch(function(){}); } catch(e){}
    } else {
      (iceBuf[key] = iceBuf[key] || []).push(cand);
    }
  }
  function localStreamFor(kind){
    if (kind === "share") return shareStream;
    if (kind === "cam") return camStream;
    if (kind === "mic") return micStream;
    return null;
  }
  function maybeAutoWant(kind, peerId){
    if (!peerId || peerId === clientId) return;
    var key = kind + "|" + peerId, now = Date.now();
    var st = wantLog[key] || { n: 0, at: 0 };
    if (now - st.at < 5000 || st.n >= 6) return;
    wantLog[key] = { n: st.n + 1, at: now };
    roomSend({ type: "want", kind: kind, to: peerId });
  }
  /* Companion re-ask: ask one real peer for all three kinds. Throttled to
     one ask per kind+peer every 5s, with NO 6-attempt cap — the companion
     may need to ask again much later, when the sharer starts sharing. */
  function wantAllFrom(peerId){
    if (!peerId || peerId === clientId) return;
    ["share", "cam", "mic"].forEach(function(k){
      var key = k + "|" + peerId, now = Date.now();
      if (now - (companionWantAt[key] || 0) < 5000) return;
      companionWantAt[key] = now;
      roomSend({ type: "want", kind: k, to: peerId });
    });
  }
  function stampMsg(msg){
    msg.from = clientId; msg.name = user.name; msg.code = roomCode; msg.at = Date.now();
    return msg;
  }
  function bcPost(msg){
    if (!bc) return;
    stampMsg(msg);
    try { bc.postMessage(msg); } catch(e){}
  }
  function roomSend(msg){
    stampMsg(msg);
    if (bc){ try { bc.postMessage(msg); } catch(e){} }
    wsRoomSend(msg);
  }
  /* FS-OFFICE-MAP: lobby seat choice travels on the same room channel. */
  window.FSMOfficeMove = function(seat, zone){ roomSend({ type: "office-move", seat: seat, zone: zone }); };
  /* The room channel is a shared broadcast bus keyed by the code itself —
     every member receives every message directly, so there is no host to
     relay through and no relay step. Kept as a no-op for older call sites. */
  function relayToOtherPeers(msg, exceptPeerId){}
  function setSyncStatus(on, text){
    var el = $("syncStatus");
    if (el) el.classList.toggle("on", !!on);
    if ($("syncStatusText")) $("syncStatusText").textContent = text;
    if ($("syncStatusText2")) $("syncStatusText2").textContent = text;
    var pel = $("peopleSyncStatus");
    if (pel) pel.classList.toggle("on", !!on);
    if ($("peopleSyncText")) $("peopleSyncText").textContent = text;
    var pdot = $("peopleSessionDot");
    if (pdot) pdot.className = "dot " + (on ? "rec" : "idle");
  }
    function peerStateText(p){
    var base = p.sharing ? 'يشارك شاشته الآن' : (p.cam ? 'الكاميرا شغالة' : 'يشاهد الشاشة');
    var bits = [base];
    if (p.isHost) bits.push('المضيف');
    bits.push(p.mic ? 'المايك مفتوح' : 'المايك مكتوم');
    if (p.hand) bits.push('رافع يده');
    return bits.join(' · ') + ' — متصل';
  }
  /* FS-LABELS 2026-12-20: small states as designed icon+label pills —
     muted red, hand amber, speaking/camera green, host gold. */
  function peerStatePills(p){
    var en = document.documentElement.lang === "en";
    function pill(cls, icon, ar, e){ return '<span class="state-pill ' + cls + '"><span class="sp-ic" aria-hidden="true">' + icon + '</span>' + (en ? e : ar) + '</span>'; }
    var out = [];
    if (p.isHost) out.push(pill("host", "♛", "المضيف", "Host"));
    out.push(p.mic ? pill("ok", "🎙", "المايك مفتوح", "Mic on") : pill("muted", "🔇", "المايك مكتوم", "Muted"));
    if (p.hand) out.push(pill("hand", "✋", "رافع يده", "Hand raised"));
    out.push(p.sharing ? pill("share", "🖥", "يشارك شاشته", "Sharing screen")
      : p.cam ? pill("ok", "🎥", "الكاميرا شغالة", "Camera on")
      : pill("camoff", "🚫", "الكاميرا مغلقة", "Camera off"));
    return out.join("");
  }
  function renderPeers(){
    setTimeout(applyMediaProfile, 50);
    var list = $("peersList");
    if (!list) return;
    list.innerHTML = "";
    var allIds = Object.keys(peers);
    var wsCids = {};
    allIds.forEach(function(id){ if (peers[id].viaWs && peers[id].cid) wsCids[peers[id].cid] = true; });
    var ids = allIds.filter(function(id){
      /* The same person reached over both transports is listed once. */
      return peers[id].viaWs || !wsCids[id];
    });
    /* FS-BATCH1: host first, then raised hands (oldest first), then the
       rest. (Sort must happen BEFORE the rows are built — sorting after
       rendering changes nothing on screen.) */
    ids.sort(function(a, b){
      var pa = peers[a] || {}, pb = peers[b] || {};
      if (!!pa.isHost !== !!pb.isHost) return pa.isHost ? -1 : 1;
      if (!!pa.hand !== !!pb.hand) return pa.hand ? -1 : 1;
      if (pa.hand && pb.hand) return (pa.handAt || 0) - (pb.handAt || 0);
      return 0;
    });
    ids.forEach(function(id, idx){
      var p = peers[id];
      var row = document.createElement("div"); row.className = "person";
      var av = document.createElement("div");
      av.className = "avatar " + peerColor(id);
      av.textContent = (p.name || "؟").trim().charAt(0) || "؟";
      var meta = document.createElement("div"); meta.className = "meta";
      var b = document.createElement("b"); b.textContent = p.name || "مشارك";
      var s = document.createElement("span"); s.className = "state-pills";
      s.innerHTML = peerStatePills(p);
      meta.appendChild(b); meta.appendChild(s);
      var dot = document.createElement("span"); dot.className = "sdot";
      row.appendChild(av); row.appendChild(meta); row.appendChild(dot);
      if (isHost){
        var acts = document.createElement("span"); acts.className = "row-actions";
        var mb = document.createElement("button"); mb.className = "mini-btn"; mb.type = "button";
        mb.textContent = p.mic ? fsmT("mtg.muteBtn", "كتم") : fsmT("mtg.mutedBtn", "مكتوم ✓"); mb.dataset.act = "mute"; mb.dataset.id = id;
        var kb = document.createElement("button"); kb.className = "mini-btn danger-mini"; kb.type = "button";
        kb.textContent = fsmT("mtg.kickBtn", "إخراج"); kb.dataset.act = "kick"; kb.dataset.id = id;
        acts.appendChild(mb); acts.appendChild(kb); row.appendChild(acts);
      }
      list.appendChild(row);
    });
    var total = 1 + ids.length;
    var _pc = $("partCount"); if (_pc) _pc.textContent = String(total) + '/' + MAX_PARTICIPANTS;
    var _tc = $("topCount"); if (_tc) _tc.textContent = String(total) + '/' + MAX_PARTICIPANTS;
    var waiting = $("waitingRow");
    if (waiting) waiting.style.display = ids.length ? "none" : "flex";
    if (ids.length) setSyncStatus(true, fsmTf("mtg.syncLive", "المزامنة: متصلة — " + total + " مشارك بنفس الغرفة " + roomCode, { total: total, code: roomCode }));
    else if (wsJoined) setSyncStatus(true, fsmTf("mtg.syncWait", "المزامنة: متصل بغرفة " + roomCode + " على خادم الشركة — بانتظار مشارك يدخل بنفس الرمز", { code: roomCode }));
    updateAloneCard();
    if (shareStream) updatePresenterChips();
    if (isCompanion) renderPopoutChips(ids);
    refreshShareWait();
    updateEmptyState();
  }
  /* Companion pop-out: who is in the room, as small avatar chips.
     FS-POPOUT-COUNT-2026-12-02: the pop-out is the sharer's own window, not
     a separate participant — it lists and counts ONLY the real participants.
     Its own connection (wsServerId / clientId) is filtered out of the ids,
     and no "you" chip is added, so the same name (e.g. "Sharer", which the
     pop-out shares with the main tab via localStorage) can never appear
     twice and the count can never include the pop-out itself. */
  function renderPopoutChips(ids){
    var chipsEl = $("popoutChips"); if (!chipsEl) return;
    chipsEl.innerHTML = "";
    var realIds = (ids || []).filter(function(id){ return id && id !== wsServerId && id !== clientId; });
    function chip2(name, id){
      var c = document.createElement("span"); c.className = "p-chip";
      var av = document.createElement("span");
      av.className = "avatar " + peerColor(id || clientId);
      av.textContent = (name || "؟").trim().charAt(0) || "؟";
      var t = document.createElement("span"); t.textContent = name || "مشارك";
      c.appendChild(av); c.appendChild(t); chipsEl.appendChild(c);
    }
    realIds.forEach(function(id){ chip2((peers[id] && peers[id].name) || "مشارك", id); });
    var pc = $("popoutCount"); if (pc) pc.textContent = "في الغرفة: " + realIds.length;
  }
  function announcePresence(extra){
    if (isCompanion) return; /* companions are invisible: never announce presence */
    var msg = { type: "presence", sharing: !!shareStream, cam: !!camStream, mic: micOn && !micMuted && !hostMuted, muted: micMuted || hostMuted, hand: handRaised, isHost: isHost };
    if (extra) for (var k in extra) msg[k] = extra[k];
    roomSend(msg);
  }
  /* One handler for room messages from either transport (the shared room
     channel or BroadcastChannel). Every member gets every message directly
     from the channel, so nothing needs relaying. */
  function handleRoomData(d, fromPeerId){
    if (!d || !d.from || d.from === clientId || d.code !== roomCode) return;
    if (d.type === "leave"){
      closePeerSigs(d.from);
      var lk = peerKeyFor(d.from);
      clearRemoteKind("share", lk); clearRemoteKind("share", d.from);
      clearRemoteKind("cam", lk); clearRemoteKind("cam", d.from);
      clearRemoteKind("mic", lk); clearRemoteKind("mic", d.from);
      removeRemoteTile(lk); removeRemoteTile(d.from);
      if (peers[d.from]){
        var leaver = peers[d.from].name || "مشارك";
        delete peers[d.from]; renderPeers();
        addSystemMsg(fsmTf("mtg.sysLeft", "غادر " + leaver + " الغرفة.", { name: leaver }));
        playBell("leave");
        showToast(fsmTf("mtg.t_left", "غادر " + leaver + " الغرفة", { name: leaver }), "leave");
      }
      return;
    }
    if (d.type === "office-move"){
      try { window.dispatchEvent(new CustomEvent("fsm-office-move", { detail: { name: d.name || "", seat: d.seat, zone: d.zone } })); } catch(e){}
    if (d.type === "recording-state"){
      try { window.dispatchEvent(new CustomEvent("fsm-recording", { detail: { recording: !!d.recording, by: d.by || d.name || "" } })); } catch(e){}
    }
      return;
    }
    if (d.type === "stream-stop"){
      clearRemoteKind(d.kind, d.from);
      if (peers[d.from]){ peers[d.from].sharing = d.kind === "share" ? false : peers[d.from].sharing; peers[d.from].cam = d.kind === "cam" ? false : peers[d.from].cam; renderPeers(); }
      return;
    }
    if (d.type === "want"){
      /* A colleague's screen announced a stream that never arrived (or its
         connection failed): re-push my live stream of that kind to them. */
      if (d.to && d.to !== clientId) return;
      var wantStream = localStreamFor(d.kind);
      if (wantStream) startOutgoing(d.from, wantStream, d.kind, true);
      return;
    }
    if (d.type === "chat"){
      if (d.mid){
        if (seenChat[d.mid]) return;
        seenChat[d.mid] = 1;
      }
      addChatMsg(d.name || "مشارك", d.text || "", false);
      relayToOtherPeers(d, fromPeerId);
      return;
    }
    if (d.type === "file-shared"){
      /* FS-BATCH2: a teammate shared a file in this meeting — refresh the
         Shared Files panel (via the Workspace hook) + show it in chat.
         Own echo is already filtered above (d.from === clientId). */
      fsmHook("file-shared", d);
      if (d.file && d.file.name) addSystemMsg(fsmTf("mtg.sysFile", "أرفق " + (d.name || "مشارك") + " ملفًا: " + d.file.name + " (" + fmtFileSize(d.file.size || 0) + ")", { name: (d.name || "مشارك"), file: d.file.name, size: fmtFileSize(d.file.size || 0) }));
      return;
    }
    if (d.type === "file-deleted"){
      /* FS-BATCH2: a file was deleted from the project — refresh panels. */
      fsmHook("file-deleted", d);
      return;
    }
    if (d.type === "pointer"){
      showRemotePointer(d);
      relayToOtherPeers(d, fromPeerId);
      return;
    }
    if (d.type === "draw"){
      /* REAL in this build: drawing strokes travel over the room channel
         (unlike the preview artifact, where drawing was local-only). A
         segment is drawn once per message id — the same stroke can arrive
         over both transports (BroadcastChannel + server). */
      if (d.mid){ if (seenDraw[d.mid]) return; seenDraw[d.mid] = 1; }
      var _dh = pointerHost(); var dr = videoRectIn(_dh.box, _dh.video);
      var fx = dr.left + (d.from2.x || 0) * dr.width, fy = dr.top + (d.from2.y || 0) * dr.height;
      var tx = dr.left + (d.to.x || 0) * dr.width, ty = dr.top + (d.to.y || 0) * dr.height;
      ctx.strokeStyle = "#ff3b30"; ctx.lineWidth = 3.5; ctx.lineCap = "round"; ctx.lineJoin = "round";
      ctx.beginPath(); ctx.moveTo(fx, fy); ctx.lineTo(tx, ty); ctx.stroke();
      presenterDrawSegment(d);
      penZoomSegment(d, (peers[d.from] && peers[d.from].name) || d.name || "مشارك");
      return;
    }
    if (d.type === "draw-clear"){
      if (d.mid){ if (seenDraw[d.mid]) return; seenDraw[d.mid] = 1; }
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      clearPresenterDraw(); clearPtrMarker();
      return;
    }
    if (d.type === "control-request"){
      /* Real request over the room channel: only the addressed peer answers.
         (The preview artifact opened this dialog locally as a simulation.) */
      if (d.to !== clientId) return;
      controlRequestFrom = d.from;
      $("dlgText").textContent = (d.name || "زميلك") + " يطلب التحكم بمؤشرك داخل المتصفح حتى يساعدك مباشرة على شاشتك. إذا وافقت، مؤشره يظهر لديك بعلامة «يتحكم» ونقراته تظهر وميض على شاشتك — ويمكنك إيقاف التحكم بأي لحظة من زر «إيقاف التحكم فورًا».";
      $("dialogBack").classList.add("show");
      return;
    }
    if (d.type === "control-response"){
      if (d.to !== clientId) return;
      if (d.approved){
        controlActive = true;
        syncControlUI();
        say(fsmT("mtg.s_ctrlGranted", "تمت الموافقة — أنت تتحكم الآن. مؤشرك يظهر عند زميلك بعلامة «يتحكم»، ونقراتك تظهر وميضًا على شاشته. أوقف التحكم بأي لحظة من زر «إيقاف التحكم فورًا» بلوحة الصلاحيات."));
        showTag("أنت تتحكم الآن — مؤشرك مسيطر");
      } else {
        controlTarget = "";
        say(fsmT("mtg.s_ctrlDenied", "انرفض طلب التحكم. المؤشر المباشر والرسم يعملان دون أي صلاحية تحكم — آمن وكافٍ لأغلب العمل."));
      }
      return;
    }
    if (d.type === "control-stop"){
      if (d.to !== clientId) return;
      if (controlGrantedTo === d.from || controlGranted){
        controlGranted = false; controlGrantedTo = "";
        syncControlUI();
        renderPeers();
        say(fsmT("mtg.s_ctrlStopped", "توقف التحكم فورًا وعادت السيطرة الكاملة إليك."));
      }
      if (controlActive){
        controlActive = false; controlTarget = "";
        syncControlUI();
        say(fsmT("mtg.s_ctrlStoppedByPeer", "أوقف زميلك التحكم — عاد مؤشرك مؤشرًا عاديًا."));
      }
      return;
    }
    if (d.type === "office-move"){
      handleRoomData({ type: "office-move", from: d.cid || d.from, seat: d.seat, zone: d.zone, code: roomCode, name: d.fromName || d.name || "مشارك" });
      return;
    }
    if (d.type === "mic-state"){
      var mk = peerKeyFor(d.from);
      if (peers[mk]){
        peers[mk].mic = !!d.mic; peers[mk].muted = !!d.muted;
        renderPeers();
        updateRemoteTileMic(mk);
      }
      return;
    }
    if (d.type === "hand"){
      var hk = peerKeyFor(d.from);
      if (peers[hk]){
        peers[hk].hand = !!d.raised;
        peers[hk].handAt = d.raised ? (d.at || Date.now()) : 0;
        renderPeers();
        updateRemoteTileHand(hk);
        updateEmptyState();
        if (d.raised) showToast(fsmTf("mtg.t_handUp", (d.name || "مشارك") + " رفع يده", { name: (d.name || "مشارك") }));
      }
      return;
    }
    if (d.type === "reaction"){
      floatReaction(d.from, d.emoji || "👍");
      return;
    }
    if (d.type === "ping"){
      showRemotePointer({ from: d.from, name: d.name, x: d.x, y: d.y });
      alertPointer(d.name || "مشارك", d.x, d.y, true);
      relayToOtherPeers(d, fromPeerId);
      return;
    }
    /* presence / hello / heartbeat all upsert the member */
    var isNew = !peers[d.from];
    var prevPeer = peers[d.from] || {};
    peers[d.from] = {
      name: d.name || prevPeer.name || "مشارك",
      sharing: !!d.sharing, cam: !!d.cam, lastSeen: Date.now(),
      cid: d.cid || prevPeer.cid || "",
      sid: d.sid || prevPeer.sid || (d._viaWs ? d.from : ""),
      viaWs: !!(d._viaWs || prevPeer.viaWs),
      mic: (d.mic !== undefined ? !!d.mic : !!prevPeer.mic),
      muted: (d.muted !== undefined ? !!d.muted : !!prevPeer.muted),
      hand: (d.hand !== undefined ? !!d.hand : !!prevPeer.hand),
      handAt: d.hand ? (d.at || prevPeer.handAt || Date.now()) : 0,
      isHost: (d.isHost !== undefined ? !!d.isHost : !!prevPeer.isHost)
    };
    /* Cross-link the same person's entry from the other transport, so media
       always targets their company-server id. */
    var thisPeer = peers[d.from];
    if (thisPeer.cid && thisPeer.sid){
      Object.keys(peers).forEach(function(k){
        if (k !== d.from && (peers[k].cid === thisPeer.cid || peers[k].sid === thisPeer.sid)){
          peers[k].cid = thisPeer.cid; peers[k].sid = thisPeer.sid;
        }
      });
    }
    renderPeers();
    /* Companion: a peer just announced it is sharing / on camera — ask for
       the tracks. This covers a sharer who starts sharing AFTER the
       companion joined (re-asks are throttled inside wantAllFrom). */
    if (isCompanion && (d.sharing || d.cam)){
      /* FS-BATCH1: remoteCamStream no longer exists (one tile per peer
         now). Check THIS peer's tile instead — the old check was always
         true and re-asked for the camera every few seconds. */
      var wt = remotePeers[d.from];
      if ((d.sharing && !remoteShareStream) || (d.cam && !(wt && wt.camStream))) wantAllFrom(d.from);
    }
    if (d.type === "hello") announcePresence();
    if (isNew){
      /* Push any live local streams straight to the newcomer over the mesh —
         only over the company-server connection (its id is the media key). */
      if (thisPeer.viaWs && thisPeer.sid === d.from){
        if (shareStream) startOutgoing(d.from, shareStream, "share");
        if (camStream) startOutgoing(d.from, camStream, "cam");
        if (micStream && micOn) startOutgoing(d.from, micStream, "mic");
      }
      if (d.type !== "heartbeat"){
        addSystemMsg(fsmTf("mtg.sysJoined", "انضم " + (d.name || "مشارك") + " إلى الغرفة " + roomCode + ".", { name: (d.name || "مشارك"), code: roomCode }));
        playJoinBell(d.name || "مشارك");
        showToast(fsmTf("mtg.t_joined", "انضم " + (d.name || "مشارك") + " إلى الغرفة", { name: (d.name || "مشارك") }));
      }
    }
  }
  function prunePeers(){
    var now = Date.now(), changed = false;
    Object.keys(peers).forEach(function(id){
      if (now - (peers[id].lastSeen || 0) > 9000){ delete peers[id]; changed = true; }
    });
    if (changed) renderPeers();
  }
  function setupRoomSync(){
    teardownRoomSync(false);
    peers = {}; seenChat = {}; renderPeers();
    if (isCompanion){
      /* Companion: WebSocket mesh ONLY. No BroadcastChannel (same-browser
         tabs would see it as a member), no hello, no presence heartbeat —
         the server still tells it who is here and relays everything. */
      pruneInt = setInterval(prunePeers, 3000);
      shareWaitInt = setInterval(refreshShareWait, 1500);
    } else {
      if ("BroadcastChannel" in window){
        try {
          bc = new BroadcastChannel("tfs-meeting-" + roomCode);
          bc.onmessage = function(ev){ handleRoomData(ev.data || {}); };
        } catch(e){ bc = null; }
      }
      bcPost({ type: "hello", sharing: false, cam: false });
      announcePresence();
      heartbeatInt = setInterval(function(){ announcePresence({ type: "heartbeat" }); prunePeers(); }, 3000);
      pruneInt = setInterval(prunePeers, 3000);
      shareWaitInt = setInterval(refreshShareWait, 1500);
    }
    startMeshRoom();
  }
  function teardownRoomSync(announceLeave){
    if (announceLeave) roomSend({ type: "leave" });
    if (heartbeatInt) clearInterval(heartbeatInt);
    if (pruneInt) clearInterval(pruneInt);
    if (shareWaitInt) clearInterval(shareWaitInt);
    heartbeatInt = pruneInt = shareWaitInt = null;
    stopMeshRoom();
    if (bc){ try { bc.close(); } catch(e){} bc = null; }
    peers = {};
  }

  /* ---------- shared room: the CODE is the room key (no host, no takeover) ----------
     The old design made the first entrant a PeerJS "host" and everyone else
     its guest: if the host's broker registration dropped, the next entrant
     silently claimed the free host id and landed in a brand-new EMPTY room
     with the same code displayed. That split-brain is the reported bug.
     Now the normalized code keys one room on the company's own signaling
     server that every device joins identically — there is no host to claim,
     so the same code can only ever open the same room. Media rides plain
     WebRTC peer connections in a mesh, signaled over that server; each
     stream kind (share/cam/mic) is a separate one-way connection owned by
     its sender, so negotiation is a single offer/answer with no glare. */
  /* Signalling runs over the company's OWN meeting server (the Future Shield
     Meeting server the team already runs) — never a public broker. The
     server only introduces peers and relays small signaling messages;
     audio, video and screen flow directly between the browsers.
     Same-host /ws, so this build works on the Railway URL, on localhost,
     and on the future meeting.thefutureshield.com domain without edits. */
  var SIGNAL_WS_URL = (window.location.protocol === "https:" ? "wss://" : "ws://") + window.location.host + "/ws";
  var ICE_CFG = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun1.l.google.com:19302" }] };
  /* FS-BATCH1: TURN, for real. The client fetches /api/config and uses
     its iceServers for every NEW peer connection. Before joining, the
     public call returns STUN only; after joining, the configToken issued
     in the 'joined' reply unlocks the TURN credentials (server-side).
     Offers that arrive before the config lands are queued, never dropped. */
  function applyIceConfig(cfg){
    if (cfg && cfg.iceServers && cfg.iceServers.length) ICE_CFG = { iceServers: cfg.iceServers };
    iceReady = true;
    var q = pendingOffers; pendingOffers = [];
    q.forEach(function(d){ handleSignal(d); });
  }
  function loadIceConfig(){
    if (typeof fetch !== 'function'){ iceReady = true; return Promise.resolve(); }
    var url = '/api/config' + (configToken ? ('?token=' + encodeURIComponent(configToken) + '&room=' + encodeURIComponent(roomCode)) : '');
    return fetch(url).then(function(r){ return r.json(); }).then(applyIceConfig).catch(function(){ iceReady = true; });
  }
  function pushMyStreamsToAll(){
    Object.keys(peers).forEach(function(k){
      var p = peers[k];
      if (p && p.viaWs && p.sid === k){
        if (shareStream) startOutgoing(k, shareStream, "share");
        if (camStream) startOutgoing(k, camStream, "cam");
        if (micStream && micOn) startOutgoing(k, micStream, "mic");
      }
    });
  }
  loadIceConfig();
  var wsConn = null, wsServerId = "", wsJoined = false, wsReconnectT = null, wsBackoff = 1000;
  function wsSend(obj){
    if (wsConn && wsConn.readyState === 1){
      try { wsConn.send(JSON.stringify(obj)); } catch(e){}
    }
  }
  /* Resolve a room peer id (clientId key, or server id) to the server-side
     id the company server routes direct messages to. */
  function sidFor(peerId){
    if (!peerId) return "";
    var p = peers[peerId];
    if (p && p.sid) return p.sid;
    var k;
    for (k in peers){ if (peers[k].cid === peerId && peers[k].sid) return peers[k].sid; }
    return (p && p.viaWs) ? peerId : "";
  }
  /* Translate internal room messages into the company server's relay kinds.
     A "leave" needs no message: the server announces peer-left itself when
     the socket closes. */
  function wsRoomSend(msg){
    if (!wsConn || wsConn.readyState !== 1) return;
    var out = null;
    if (msg.type === "presence" || msg.type === "hello" || msg.type === "heartbeat"){
      out = { type: "track-info", tfsType: msg.type, cid: clientId, sharing: !!msg.sharing, cam: !!msg.cam };
    } else if (msg.type === "stream-stop"){
      out = { type: "track-info", tfsType: "stream-stop", cid: clientId, stopKind: msg.kind };
    } else if (msg.type === "chat"){
      out = { type: "chat", cid: clientId, text: msg.text, mid: msg.mid };
    } else if (msg.type === "pointer"){
      out = { type: "pointer", cid: clientId, x: msg.x, y: msg.y, controlling: !!msg.controlling, off: !!msg.off };
    } else if (msg.type === "ping"){
      out = { type: "pointer-click", cid: clientId, x: msg.x, y: msg.y };
    } else if (msg.type === "draw"){
      out = { type: "draw", cid: clientId, from2: msg.from2, to: msg.to, mid: msg.mid };
    } else if (msg.type === "draw-clear"){
      out = { type: "draw-clear", cid: clientId, mid: msg.mid };
    } else if (msg.type === "control-request" || msg.type === "control-response" || msg.type === "control-stop"){
      /* Targeted only: same-browser peers already got this over
         BroadcastChannel, so skip the server hop when no server id exists
         (otherwise the server would broadcast it and every peer would see
         a dialog meant for one person). */
      var csid = sidFor(msg.to);
      if (!csid) return;
      out = { type: msg.type, cid: clientId, approved: !!msg.approved, to: csid };
    } else if (msg.type === "want"){
      out = { type: "renegotiate-request", wantKind: msg.kind };
      var tp = peers[msg.to];
      if (tp && tp.sid) out.to = tp.sid;
    } else if (msg.type === "mic-state"){
      out = { type: "mic-state", cid: clientId, mic: !!msg.mic, muted: !!msg.muted };
    } else if (msg.type === "hand"){
      out = { type: "hand", cid: clientId, raised: !!msg.raised, at: msg.at || Date.now() };
    } else if (msg.type === "reaction"){
      out = { type: "reaction", cid: clientId, emoji: msg.emoji };
    } else if (msg.type === "office-move"){
      out = { type: "office-move", cid: clientId, seat: msg.seat, zone: msg.zone };
    } else if (msg.type === "recording-state"){
      out = { type: "recording-state", cid: clientId, recording: !!msg.recording, by: msg.by || "" };
    } else if (msg.type === "file-shared"){
      /* FS-BATCH2: file events MUST travel over the server too — the
         BroadcastChannel above only reaches tabs in the SAME browser, so
         without this branch teammates on other devices never saw a file
         shared live (they only got it on a later reload, from /api/workspace). */
      out = { type: "file-shared", cid: clientId, file: msg.file, projectId: msg.projectId || "" };
    } else if (msg.type === "file-deleted"){
      out = { type: "file-deleted", cid: clientId, fileId: msg.fileId, projectId: msg.projectId || "" };
    } else {
      return;
    }
    wsSend(out);
  }
    function upsertServerPeer(sid, name, silent, extra){
    if (!sid) return;
    var isNew = !peers[sid];
    var prev = peers[sid] || {};
    var ex = extra || {};
    peers[sid] = {
      name: name || prev.name || "مشارك",
      sharing: !!prev.sharing, cam: !!prev.cam, lastSeen: Date.now(),
      cid: prev.cid || "", sid: sid, viaWs: true,
      isHost: (ex.isHost !== undefined ? !!ex.isHost : !!prev.isHost),
      mic: (ex.mic !== undefined ? !!ex.mic : !!prev.mic),
      hand: (ex.hand !== undefined ? !!ex.hand : !!prev.hand),
      handAt: prev.handAt || 0
    };
    renderPeers();
    if (isNew && !silent){
      addSystemMsg(fsmTf("mtg.sysJoined", "انضم " + (name || "مشارك") + " إلى الغرفة " + roomCode + ".", { name: (name || "مشارك"), code: roomCode }));
      playJoinBell(name || "مشارك");
      showToast(fsmTf("mtg.t_joined", "انضم " + (name || "مشارك") + " إلى الغرفة", { name: (name || "مشارك") }));
      if (shareStream) startOutgoing(sid, shareStream, "share");
      if (camStream) startOutgoing(sid, camStream, "cam");
      if (micStream && micOn) startOutgoing(sid, micStream, "mic");
    }
  }
  /* Everything the company server relays, translated into the room's
     internal message shapes. The server stamps each relayed message with
     the sender's server id (from) and display name (fromName), and keeps
     every room isolated on the server side. */
  function handleWsMessage(d){
    if (!d || !d.type) return;
    if (d.type === "joined"){
      wsServerId = d.id; wsJoined = true;
      isHost = !!d.isHost; hostId = d.hostId || ""; configToken = d.configToken || "";
      refreshHostUI();
      setSyncStatus(true, "متصل — الغرفة " + roomCode + " على أي جهاز");
      addSystemMsg(fsmTf("mtg.sysConnected", "اتصلت بغرفة " + roomCode + " على خادم اجتماعات الشركة الخاص. كل من يدخل بنفس الرمز — موبايل أو كمبيوتر — يدخل هذه الغرفة نفسها ويظهر هنا.", { code: roomCode }));
      (d.peers || []).forEach(function(p){ upsertServerPeer(p.id, p.name, true, p); });
      renderPeers();
      /* FS-BELLFIX-2026-12-03: self-entry chime — the local user hears ONE
         bell confirming entry, even when alone in the room. Guarded to
         exactly once per entry (reconnect / peer refresh must not re-ring),
         and skipped for the companion pop-out (main tab already rings) and
         for the admitted path (handleAdmitted already rang once). */
      if (!isCompanion && !selfEntryBellPlayed){
        selfEntryBellPlayed = true;
        if (soundsEnabled){ playBell('join'); showToast(fsmT("mtg.t_enteredBell", "دخلت الغرفة — الجرس يعمل")); }
      }
      announcePresence();
      /* FS-BATCH1: push my streams only after the TURN config lands, so
         the peer connections are built with the real ICE servers. */
      loadIceConfig().then(function(){ pushMyStreamsToAll(); });
      /* Companion: ask every real peer for their tracks (it has none to push). */
      if (isCompanion) Object.keys(peers).forEach(function(k){ wantAllFrom(k); });
      return;
    }
    if (d.type === "room-project"){
      /* FS-BATCH2: the server tells a joiner which project this room belongs
         to (the creator joined via "ابدأ اجتماع"; we joined by typing the
         room code, or were admitted from the waiting room). Set the active
         project and re-run the room-enter hook so the project chip and the
         Shared Files panel show this room's files. Idempotent: firing the
         hook twice (once from enterRoom, once here) only re-renders. */
      if (typeof d.projectId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(d.projectId)){
        activeProjectId = d.projectId;
        fsmHook("room-enter", { projectId: d.projectId });
      }
      return;
    }
    if (d.type === "peer-joined"){
      var pj = d.peer || {};
      upsertServerPeer(pj.id, pj.name, false, pj);
      announcePresence();
      if (isCompanion && pj.id) wantAllFrom(pj.id);
      return;
    }
    if (d.type === "peer-left"){
      var hadPeer = !!(peers[d.id] || Object.keys(peers).some(function(k){ return peers[k].sid === d.id; }));
      var leftName = (peers[d.id] && peers[d.id].name) || d.name || "مشارك";
      Object.keys(remotePointers).forEach(function(k){
        if (k === d.id || (peers[k] && peers[k].sid === d.id) ||
            Object.keys(peers).some(function(pk){ return (pk === d.id || peers[pk].sid === d.id) && peers[pk].cid === k; }))
          hideRemotePointer(k);
      });
      closePeerSigs(d.id);
      clearRemoteKind("share", d.id);
      clearRemoteKind("cam", d.id);
      clearRemoteKind("mic", d.id);
      removeRemoteTile(d.id);
      Object.keys(peers).forEach(function(k){ if (k === d.id || peers[k].sid === d.id) delete peers[k]; });
      renderPeers();
      if (hadPeer){
        addSystemMsg(fsmTf("mtg.sysLeft", "غادر " + leftName + " الغرفة.", { name: leftName }));
        playBell("leave");
        showToast(fsmTf("mtg.t_left", "غادر " + leftName + " الغرفة", { name: leftName }), "leave");
      }
      return;
    }
    /* FS-BATCH1: host / waiting-room / host-command messages from the server. */
    if (d.type === "host"){
      isHost = true; refreshHostUI();
      showToast(fsmT("mtg.t_becameHost", "أصبحت مضيف الغرفة — غادر المضيف السابق"), "waiting");
      say(fsmT("mtg.s_becameHost", "أصبحت مضيف الغرفة. يمكنك قبول الداخلين من غرفة الانتظار، وكتم الكل أو إخراج مشارك من لوحة المضيف."));
      return;
    }
    if (d.type === "host-changed"){
      hostId = d.hostId || "";
      Object.keys(peers).forEach(function(k){ peers[k].isHost = (k === d.hostId) || (peers[k].sid === d.hostId); });
      refreshHostUI(); renderPeers();
      return;
    }
    if (d.type === "waiting" || d.type === "room-full"){
      showWaitingView(d.type === "room-full" ? fsmT("wait.full", "الغرفة ممتلئة الآن. ابقَ هنا — ستدخل عندما يتوفر مكان ويوافق المضيف.") : fsmT("wait.title", "بانتظار موافقة المضيف…"), d.type === "room-full");
      return;
    }
    if (d.type === "admitted"){
      handleAdmitted(d);
      return;
    }
    if (d.type === "declined"){
      hideWaitingView();
      stopMeshRoom();
      showLobbyNotice(fsmT("mtg.s_denied", "رفض المضيف دخولك إلى الغرفة."));
      say(fsmT("mtg.s_denied", "رفض المضيف دخولك إلى الغرفة."));
      return;
    }
    if (d.type === "waiting-request"){
      var wp = d.peer || {};
      waitingList[wp.id] = { name: wp.name || "مشارك", email: wp.email || "", full: !!d.full };
      renderWaitingList();
      playBell("waiting");
      showToast(fsmTf("mtg.t_waitingReq", (wp.name || "مشارك") + " يطلب الدخول إلى الغرفة", { name: (wp.name || "مشارك") }), "waiting");
      return;
    }
    if (d.type === "waiting-left"){
      removeWaitingItem(d.id);
      return;
    }
    if (d.type === "admit-failed"){
      showToast(fsmT("mtg.t_roomFull", "الغرفة ممتلئة — لا يوجد مكان فارغ بعد."), "waiting");
      return;
    }
    if (d.type === "host-mute"){
      applyHostMute(!!d.muted);
      return;
    }
    if (d.type === "host-muted-all"){
      showToast(fsmT("mtg.t_muteAll", "المضيف كتم الكل"), "waiting");
      return;
    }
    if (d.type === "kicked"){
      leaveRoom();
      showLobbyNotice(fsmT("mtg.s_kicked", "أخرجك المضيف من الغرفة."));
      return;
    }
    if (d.type === "meeting-ended"){
      leaveRoom();
      showLobbyNotice(fsmT("mtg.s_ended", "أنهى المضيف الاجتماع للجميع."));
      return;
    }
    if (d.type === "error"){
      if (!$("waitingView").classList.contains("hidden")){
        $("waitingText").textContent = fsmT("mtg.s_joinErr", "تعذر الدخول. حاول مرة أخرى.");
      } else if (pendingJoinRequest){
        pendingJoinRequest = false;
        stopMeshRoom();
        showLobbyNotice(fsmT("mtg.s_joinErr", "تعذر الدخول. حاول مرة أخرى."));
      } else {
        showLobbyNotice(fsmT("mtg.s_err", "حدث خطأ. حاول مرة أخرى."));
      }
      return;
    }
    if (d.type === "mic-state"){
      handleRoomData({ type: "mic-state", from: d.cid || d.from, mic: !!d.mic, muted: !!d.muted, code: roomCode, name: d.fromName || d.name || "مشارك" });
      return;
    }
    if (d.type === "hand"){
      handleRoomData({ type: "hand", from: d.cid || d.from, raised: !!d.raised, at: d.at, code: roomCode, name: d.fromName || d.name || "مشارك" });
      return;
    }
    if (d.type === "reaction"){
      handleRoomData({ type: "reaction", from: d.cid || d.from, emoji: d.emoji, code: roomCode, name: d.fromName || d.name || "مشارك" });
      return;
    }
    if (d.type === "offer" || d.type === "answer" || d.type === "ice-candidate"){
      handleSignal({
        type: "signal", from: d.from, kind: d.kind, name: d.fromName,
        sig: d.type === "ice-candidate" ? "ice" : d.type,
        sdp: d.sdp, candidate: d.candidate, flow: d.flow, code: roomCode
      });
      return;
    }
    if (d.type === "track-info"){
      if (d.tfsType === "stream-stop"){
        handleRoomData({ type: "stream-stop", from: d.from, kind: d.stopKind, code: roomCode, name: d.fromName });
      } else {
        handleRoomData({ type: d.tfsType || "presence", from: d.from, cid: d.cid || "", sid: d.from, _viaWs: true, sharing: !!d.sharing, cam: !!d.cam, code: roomCode, name: d.fromName || d.name || "مشارك" });
      }
      return;
    }
    if (d.type === "chat"){
      handleRoomData({ type: "chat", from: d.cid || d.from, name: d.fromName || d.name || "مشارك", text: d.text || "", mid: d.mid, code: roomCode });
      return;
    }
    if (d.type === "file-shared"){
      /* FS-BATCH2: server-relayed file event (other transport than BC). */
      handleRoomData({ type: "file-shared", from: d.cid || d.from, name: d.fromName || d.name || "مشارك", file: d.file || null, projectId: d.projectId || "", code: roomCode });
      return;
    }
    if (d.type === "file-deleted"){
      handleRoomData({ type: "file-deleted", from: d.cid || d.from, fileId: d.fileId || "", projectId: d.projectId || "", code: roomCode });
      return;
    }
    if (d.type === "pointer"){
      handleRoomData({ type: "pointer", from: d.cid || d.from, name: d.fromName || d.name || "مشارك", x: d.x, y: d.y, controlling: !!d.controlling, off: !!d.off, code: roomCode });
      return;
    }
    if (d.type === "pointer-click"){
      handleRoomData({ type: "ping", from: d.cid || d.from, name: d.fromName || d.name || "مشارك", x: d.x, y: d.y, code: roomCode });
      return;
    }
    if (d.type === "renegotiate-request"){
      handleRoomData({ type: "want", from: d.from, kind: d.wantKind, to: d.to ? clientId : "", code: roomCode });
      return;
    }
    if (d.type === "draw"){
      handleRoomData({ type: "draw", from: d.cid || d.from, from2: d.from2, to: d.to, mid: d.mid, code: roomCode });
      return;
    }
    if (d.type === "draw-clear"){
      handleRoomData({ type: "draw-clear", from: d.cid || d.from, mid: d.mid, code: roomCode });
      return;
    }
    if (d.type === "control-request"){
      handleRoomData({ type: "control-request", from: d.cid || d.from, name: d.fromName || d.name || "زميلك", to: d.to ? clientId : "", code: roomCode });
      return;
    }
    if (d.type === "control-response"){
      handleRoomData({ type: "control-response", from: d.cid || d.from, approved: !!d.approved, to: d.to ? clientId : "", code: roomCode });
      return;
    }
    if (d.type === "control-stop"){
      handleRoomData({ type: "control-stop", from: d.cid || d.from, to: d.to ? clientId : "", code: roomCode });
      return;
    }
  }
  function startMeshRoom(){
    meshActive = true;
    wsBackoff = 1000;
    setSyncStatus(false, "جارٍ الاتصال…");
    connectWs();
  }
  function connectWs(){
    if (!meshActive) return;
    var ws;
    try { ws = new WebSocket(SIGNAL_WS_URL); } catch(e){ scheduleWsReconnect(); return; }
    wsConn = ws;
    ws.onopen = function(){
      if (!meshActive) return;
      wsBackoff = 1000;
      if (pendingJoinRequest){
        pendingJoinRequest = false;
        wsSend({ type: "join-request", room: roomCode, name: user.name, email: user.email });
      } else {
        wsSend({ type: "join", room: roomCode, name: user.name, email: user.email, role: isCompanion ? "companion" : "member", projectId: activeProjectId || undefined });
      }
    };
    ws.onmessage = function(ev){
      if (!meshActive) return;
      var d = null;
      try { d = JSON.parse(ev.data); } catch(e){ return; }
      handleWsMessage(d);
    };
    ws.onclose = function(){
      if (wsConn === ws) wsConn = null;
      wsJoined = false; wsServerId = "";
      if (meshActive){
        setSyncStatus(false, "انقطع الاتصال — جارٍ إعادة الاتصال بالغرفة " + roomCode + "…");
        scheduleWsReconnect();
      }
    };
    ws.onerror = function(){ try { ws.close(); } catch(e){} };
  }
  function scheduleWsReconnect(){
    if (!meshActive || wsReconnectT) return;
    var delay = wsBackoff;
    wsBackoff = Math.min(wsBackoff * 2, 10000);
    wsReconnectT = setTimeout(function(){ wsReconnectT = null; connectWs(); }, delay);
  }
  function stopMeshRoom(){
    meshActive = false;
    if (wsReconnectT) clearTimeout(wsReconnectT); wsReconnectT = null;
    Object.keys(sigConns).forEach(function(k){ closeSig(k); });
    sigConns = {};
    if (wsConn){ try { wsConn.close(); } catch(e){} wsConn = null; }
    wsJoined = false; wsServerId = "";
    remoteSrc = { share: "", cam: "", mic: "" };
    clearRemoteMedia();
  }
  function sendSignal(target, kind, sig, data){
    var peer = peers[target];
    /* Fall back to the target id itself: it may be a server id we never
       upserted — an invisible companion asking for a re-push. The server
       routes by id and drops unknown ids harmlessly, so this is safe. */
    var toSid = peer && peer.sid ? peer.sid : target;
    if (!toSid || !wsConn || wsConn.readyState !== 1) return;
    var out = { to: toSid, kind: kind };
    if (sig === "offer"){ out.type = "offer"; out.sdp = data && data.sdp; }
    else if (sig === "answer"){ out.type = "answer"; out.sdp = data && data.sdp; }
    else if (sig === "ice"){ out.type = "ice-candidate"; out.candidate = data && data.candidate; out.flow = data && data.flow; }
    else return;
    wsSend(out);
  }
  function sigKey(peerId, kind, dir){ return peerId + "|" + kind + "|" + dir; }
  function closeSig(key){
    var pc = sigConns[key];
    if (pc){ try { pc.close(); } catch(e){} delete sigConns[key]; }
    delete outStreams[key];
  }
  function closePeerSigs(peerId){
    Object.keys(sigConns).forEach(function(k){
      if (k.indexOf(peerId + "|") === 0) closeSig(k);
    });
  }
  function newPeerConn(key){
    var pc = new RTCPeerConnection(ICE_CFG);
    sigConns[key] = pc;
    return pc;
  }

  /* FS-AUDIO-FIRST: profiles + Opus + stats. Pure helpers first so the
     thresholds can be simulated in tests without a live call. */
  function participantTotal(){ return 1 + Object.keys(peers).filter(function(id){ return id !== clientId; }).length; }
  function mediaProfile(total, degrade, audioOnly){
    total = Math.max(1, total || 1); degrade = degrade || 0;
    var pr = total <= 2 ? { camW:640, camH:360, camFps:24, camCap:700000, shareCap:2500000, shareFps:30, shareW:1920 }
      : total === 3 ? { camW:480, camH:270, camFps:20, camCap:350000, shareCap:1500000, shareFps:24, shareW:1920 }
      : total === 4 ? { camW:426, camH:240, camFps:15, camCap:220000, shareCap:1100000, shareFps:15, shareW:1600 }
      : total <= 6 ? { camW:320, camH:180, camFps:12, camCap:140000, shareCap:800000, shareFps:12, shareW:1280 }
      : { camW:256, camH:144, camFps:10, camCap:90000, shareCap:600000, shareFps:10, shareW:1280 };
    if (degrade === 1){ pr.camCap = Math.round(pr.camCap * 0.55); pr.shareCap = Math.round(pr.shareCap * 0.65); pr.camFps = Math.max(8, Math.round(pr.camFps * 0.7)); pr.shareFps = Math.max(8, Math.round(pr.shareFps * 0.7)); }
    if (degrade >= 2){ pr.camCap = 60000; pr.shareCap = 350000; pr.camFps = 8; pr.shareFps = 8; pr.camW = 256; pr.camH = 144; }
    pr.audioCap = 64000; pr.audioOnly = !!audioOnly;
    return pr;
  }
  function tuneOpusSdp(sdp){
    if (!sdp || sdp.indexOf("opus/48000") < 0) return sdp;
    return sdp.split(/\r\n|\n/).map(function(line){
      var m = line.match(/^a=rtpmap:(\d+) opus\/48000/i);
      if (m) tuneOpusSdp._pt = m[1];
      return line;
    }).join("\r\n").replace(new RegExp("a=fmtp:" + (tuneOpusSdp._pt || "111") + " ([^\\r\\n]*)"), function(all, params){
      var keep = params.split(";").filter(function(x){ return !/^(useinbandfec|usedtx|maxaveragebitrate|stereo|sprop-stereo|minptime|maxplaybackrate)=/.test(x.trim()); });
      keep.push("minptime=10", "useinbandfec=1", "usedtx=1", "maxaveragebitrate=64000", "stereo=0", "sprop-stereo=0", "maxplaybackrate=48000");
      return "a=fmtp:" + tuneOpusSdp._pt + " " + keep.join(";");
    });
  }
  function applySenderCaps(pc, kind){
    if (!pc || !pc.getSenders) return;
    var pr = mediaProfile(participantTotal(), mediaDegrade, audioOnlyMode);
    pc.getSenders().forEach(function(sn){
      if (!sn.track) return;
      try {
        var prm = sn.getParameters(); if (!prm.encodings || !prm.encodings.length) prm.encodings = [{}];
        var enc = prm.encodings[0];
        if (kind === "mic"){ enc.maxBitrate = pr.audioCap; enc.priority = "high"; enc.networkPriority = "high"; enc.active = true; }
        else if (kind === "share"){ enc.maxBitrate = pr.shareCap; enc.maxFramerate = pr.shareFps; enc.priority = "medium"; enc.networkPriority = "medium"; enc.active = true; prm.degradationPreference = "maintain-resolution"; }
        else { enc.maxBitrate = Math.round(pr.camCap * ((shareStream || remoteShareStream) ? 0.6 : 1)); enc.maxFramerate = pr.camFps; enc.priority = "low"; enc.networkPriority = "low"; enc.active = !audioOnlyMode; prm.degradationPreference = "maintain-framerate"; }
        sn.setParameters(prm).catch(function(){});
      } catch(e){}
    });
  }
  function applyMediaProfile(){
    var pr = mediaProfile(participantTotal(), mediaDegrade, audioOnlyMode);
    Object.keys(sigConns).forEach(function(k){
      var parts = k.split("|");
      if (parts[2] === "out") applySenderCaps(sigConns[k], parts[1]);
    });
    if (camStream) camStream.getVideoTracks().forEach(function(t){
      if (t.applyConstraints) t.applyConstraints({ width:{ideal:pr.camW,max:pr.camW}, height:{ideal:pr.camH,max:pr.camH}, frameRate:{ideal:pr.camFps,max:pr.camFps} }).catch(function(){});
    });
    if (shareStream) shareStream.getVideoTracks().forEach(function(t){
      if (t.applyConstraints) t.applyConstraints({ width:{max:pr.shareW}, frameRate:{ideal:pr.shareFps,max:pr.shareFps} }).catch(function(){});
    });
  }
  function setAudioOnly(on, auto){
    audioOnlyMode = !!on;
    var b = $("audioOnlyBtn");
    if (b){ b.classList.toggle("active", audioOnlyMode); b.setAttribute("aria-pressed", audioOnlyMode ? "true" : "false"); var lb = $("audioOnlyBtnLabel"); if (lb) lb.textContent = audioOnlyMode ? "إظهار الفيديو" : "صوت فقط"; }
    Object.keys(remotePeers).forEach(function(id){
      var t = remotePeers[id]; if (!t || !t.videoEl) return;
      if (audioOnlyMode){ try { t.videoEl.pause(); } catch(e){} t.el.classList.add("audio-only"); }
      else if (t.camStream){ t.el.classList.remove("audio-only"); var pp = t.videoEl.play(); if (pp && pp.catch) pp.catch(function(){}); }
    });
    applyMediaProfile();
    if (!auto) say(audioOnlyMode ? "وضع «صوت فقط» مفعّل: أوقفنا فيديو الكاميرات الوارد والصادر لحماية الصوت، وبقيت مشاركة الشاشة والصوت يعملان." : "أعدنا إظهار الفيديو.");
  }
  function qualityOf(m){
    if (!m) return "good";
    if ((m.audioLoss || 0) > 0.08 || (m.jitter || 0) > 0.08 || (m.fractionLost || 0) > 0.08 || (m.rtt || 0) > 0.5) return "poor";
    if ((m.audioLoss || 0) > 0.03 || (m.jitter || 0) > 0.04 || (m.fractionLost || 0) > 0.03 || (m.rtt || 0) > 0.3 || (m.videoLoss || 0) > 0.08) return "fair";
    return "good";
  }
  function updateTileQuality(id, q){
    peerQuality[id] = q;
    var t = remotePeers[id]; if (!t) return;
    if (!t.qualityEl){
      var qe = document.createElement("span"); qe.className = "conn-q";
      t.el.querySelector(".tname").appendChild(qe); t.qualityEl = qe;
    }
    var label = q === "poor" ? "● ضعيف" : q === "fair" ? "● متوسط" : "● جيد";
    t.qualityEl.textContent = label;
    t.qualityEl.className = "conn-q q-" + q;
    t.qualityEl.title = "جودة الاتصال مع هذا المشارك";
  }
  /* Per-peer audio repair: only this pair renegotiates; everyone else and
     the room stay untouched. Re-attaches the audio element first (a stale
     element is a common silent-pair cause), then asks sender to re-push. */
  var peerAudioRepairAt = {}, peerSilentStreak = {};
  function repairPeerAudio(id, auto){
    if (!id || id === clientId) return;
    var now = Date.now();
    if (auto && now - (peerAudioRepairAt[id] || 0) < 20000) return;
    peerAudioRepairAt[id] = now; peerSilentStreak[id] = 0;
    var t = remotePeers[id];
    if (t && t.audioEl){
      var stream = t.micStream;
      try { t.audioEl.pause(); t.audioEl.srcObject = null; } catch(e){}
      if (stream){ t.audioEl.srcObject = stream; t.audioEl.muted = false; t.audioEl.volume = 1; var ap = t.audioEl.play(); if (ap && ap.catch) ap.catch(function(){}); }
    }
    closeSig(sigKey(id, "mic", "in"));
    wantLog["mic|" + id] = { n: 0, at: 0 };
    roomSend({ type: "want", kind: "mic", to: id });
    if (!auto) showToast("جارٍ إصلاح صوت " + ((peers[id] && peers[id].name) || "هذا المشارك") + " فقط — دون مغادرة الاجتماع");
  }
  function statsTick(){
    if (!roomCode || isCompanion) return;
    var keys = Object.keys(sigConns);
    Object.keys(statsPrev).forEach(function(k){
      var connKey = k.split("|").slice(0, 3).join("|");
      if (!sigConns[connKey]) delete statsPrev[k];
    });
    if (!keys.length) return;
    var perPeer = {}, jobs = keys.map(function(key){
      var pc = sigConns[key], parts = key.split("|"), peerId = parts[0], kind = parts[1], dir = parts[2];
      if (!pc || !pc.getStats) return Promise.resolve();
      return pc.getStats().then(function(report){
        var m = perPeer[peerId] || (perPeer[peerId] = {});
        report.forEach(function(st){
          var prevKey = key + "|" + st.id, prev = statsPrev[prevKey] || {};
          if (st.type === "inbound-rtp" && (st.kind === "audio" || st.mediaType === "audio")){
            var dRecv = Math.max(0, (st.packetsReceived || 0) - (prev.packetsReceived || 0));
            var dLost = Math.max(0, (st.packetsLost || 0) - (prev.packetsLost || 0));
            if (prev.packetsReceived !== undefined && dRecv + dLost > 0) m.audioLoss = dLost / (dRecv + dLost);
            if (st.jitter !== undefined) m.jitter = st.jitter;
            if (kind === "mic" && dir === "in") m.micPacketsDelta = dRecv;
          }
          if (st.type === "inbound-rtp" && (st.kind === "video" || st.mediaType === "video")){
            var vRecv = Math.max(0, (st.packetsReceived || 0) - (prev.packetsReceived || 0));
            var vLost = Math.max(0, (st.packetsLost || 0) - (prev.packetsLost || 0));
            if (prev.packetsReceived !== undefined && vRecv + vLost > 0) m.videoLoss = vLost / (vRecv + vLost);
          }
          if (st.type === "outbound-rtp" && kind === "share" && dir === "out"){
            var dSent = Math.max(0, (st.packetsSent || 0) - (prev.packetsSent || 0));
            if (prev.packetsSent !== undefined) m.shareSentDelta = dSent;
          }
          if (st.type === "remote-inbound-rtp"){
            if (st.fractionLost !== undefined) m.fractionLost = Math.max(m.fractionLost || 0, st.fractionLost);
            if (st.roundTripTime !== undefined) m.rtt = Math.max(m.rtt || 0, st.roundTripTime);
          }
          if (st.type === "candidate-pair" && (st.nominated || st.selected) && st.currentRoundTripTime !== undefined)
            m.rtt = Math.max(m.rtt || 0, st.currentRoundTripTime);
          statsPrev[prevKey] = { packetsReceived: st.packetsReceived, packetsLost: st.packetsLost, packetsSent: st.packetsSent };
        });
      }).catch(function(){});
    });
    Promise.all(jobs).then(function(){
      var worst = "good";
      /* Endurance watchdog: share sending no packets -> re-push share only. */
      if (shareStream && !shareTrackDead()){
        var anySent = false, anyShareStats = false;
        Object.keys(perPeer).forEach(function(id){ if (perPeer[id].shareSentDelta !== undefined){ anyShareStats = true; if (perPeer[id].shareSentDelta > 0) anySent = true; } });
        if (anyShareStats && !anySent){
          window.__fsmShareStall = (window.__fsmShareStall || 0) + 1;
          if (window.__fsmShareStall >= 3 && Date.now() - (window.__fsmShareRepushAt || 0) > 30000){
            window.__fsmShareRepushAt = Date.now(); window.__fsmShareStall = 0;
            Object.keys(peers).forEach(function(id){ startOutgoing(id, shareStream, "share", true); });
            showToast("أعدنا إرسال مشاركة الشاشة تلقائيًا دون مغادرة الاجتماع");
          }
        } else window.__fsmShareStall = 0;
      }
      window.__fsmStatsTicks = (window.__fsmStatsTicks || 0) + 1;
      if (window.__fsmStatsTicks % 20 === 0) applyMediaProfile(); /* minute re-tune for long sessions */
      Object.keys(perPeer).forEach(function(id){
        var q = qualityOf(perPeer[id]);
        updateTileQuality(id, q);
        if (q === "poor") worst = "poor"; else if (q === "fair" && worst === "good") worst = "fair";
        /* Silent-pair detection: peer says mic open but no audio packets
           arrive to ME (others may hear him fine) -> repair this pair. */
        var p = peers[id];
        if (p && p.mic && perPeer[id].micPacketsDelta === 0){
          peerSilentStreak[id] = (peerSilentStreak[id] || 0) + 1;
          if (peerSilentStreak[id] >= 3) repairPeerAudio(id, true);
        } else peerSilentStreak[id] = 0;
      });
      if (worst === "poor"){
        poorStreak++; goodStreak = 0;
        if (poorStreak >= 2 && mediaDegrade < 2){ mediaDegrade++; applyMediaProfile(); }
        if (poorStreak >= 3){
          /* Auto ICE restart for degraded outgoing audio first. */
          Object.keys(sigConns).forEach(function(k){
            var parts = k.split("|");
            if (parts[1] !== "mic" || parts[2] !== "out") return;
            var pc = sigConns[k], now = Date.now();
            if (!pc || now - (iceRestartAt[k] || 0) < 30000) return;
            if (pc.connectionState === "connected" && qualityOf(perPeer[parts[0]]) !== "poor") return;
            iceRestartAt[k] = now;
            pc.createOffer({ iceRestart: true }).then(function(o){ o.sdp = tuneOpusSdp(o.sdp); return pc.setLocalDescription(o); })
              .then(function(){ sendSignal(parts[0], "mic", "offer", { sdp: pc.localDescription }); })
              .catch(function(){ if (micStream && micOn) startOutgoing(parts[0], micStream, "mic", true); });
          });
          if (!audioOnlyMode && Date.now() - audioOnlySuggestedAt > 120000){
            audioOnlySuggestedAt = Date.now();
            showToast("الاتصال ضعيف — جرّب «صوت فقط» من المزيد لحماية الصوت", "waiting");
            say("الاتصال ضعيف الآن. خفّضنا الفيديو تلقائيًا لحماية الصوت، ويمكنك تفعيل «صوت فقط» من المزيد إذا استمر التقطيع.");
          }
        }
      } else if (worst === "good"){
        goodStreak++; poorStreak = 0;
        if (goodStreak >= 4 && mediaDegrade > 0){ mediaDegrade--; goodStreak = 0; applyMediaProfile(); }
      } else { poorStreak = 0; goodStreak = 0; }
    });
  }
  setInterval(statsTick, 3000);

  /* Owner side: push one local stream kind to one peer. A healthy connection
     for the same stream is left alone (re-creating it mid-negotiation used
     to strand the receiver on the waiting screen); a failed one re-offers
     itself once, and a peer can force a fresh push with a "want" message. */
  function startOutgoing(peerId, stream, kind, force){
    if (!stream || !peerId || peerId === clientId) return;
    if (!iceReady){ setTimeout(function(){ if (peers[peerId] && localStreamFor(kind)) startOutgoing(peerId, localStreamFor(kind), kind, force); }, 600); return; }
    var key = sigKey(peerId, kind, "out");
    var existing = sigConns[key];
    if (!force && existing && outStreams[key] === stream.id &&
        existing.connectionState !== "failed" && existing.connectionState !== "closed" &&
        existing.signalingState !== "closed"){
      return;
    }
    closeSig(key);
    outStreams[key] = stream.id;
    var pc = newPeerConn(key);
    stream.getTracks().forEach(function(t){ try { pc.addTrack(t, stream); } catch(e){} });
    applySenderCaps(pc, kind);
    pc._tries = (existing && existing._tries) || 0;
    pc._watch = setTimeout(function(){
      if (sigConns[key] !== pc) return;
      if (pc.connectionState !== "connected" && pc._tries < 3){
        pc._tries++;
        var cur = localStreamFor(kind);
        if (cur && peers[peerId]) startOutgoing(peerId, cur, kind, true);
      }
    }, 6000);
    pc.onicecandidate = function(ev){
      if (ev.candidate) sendSignal(peerId, kind, "ice", { candidate: ev.candidate.toJSON(), flow: "offer" });
    };
    pc.onconnectionstatechange = function(){
      if (sigConns[key] !== pc) return;
      if (pc.connectionState === "disconnected"){
        setTimeout(function(){
          if (sigConns[key] !== pc || pc.connectionState === "connected") return;
          pc.createOffer({ iceRestart: true }).then(function(o){ o.sdp = tuneOpusSdp(o.sdp); return pc.setLocalDescription(o); })
            .then(function(){ sendSignal(peerId, kind, "offer", { sdp: pc.localDescription }); })
            .catch(function(){ var cur = localStreamFor(kind); if (cur && peers[peerId]) startOutgoing(peerId, cur, kind, true); });
        }, 2500);
      }
      if (pc.connectionState === "failed"){
        closeSig(key);
        setTimeout(function(){
          var cur = localStreamFor(kind);
          if (cur && peers[peerId]) startOutgoing(peerId, cur, kind, true);
        }, 900);
      }
    };
    pc.createOffer().then(function(offer){
      offer.sdp = tuneOpusSdp(offer.sdp);
      return pc.setLocalDescription(offer);
    }).then(function(){
      sendSignal(peerId, kind, "offer", { sdp: pc.localDescription });
    }).catch(function(){});
  }
  function broadcastLocalStream(stream, kind){
    Object.keys(peers).forEach(function(peerId){ startOutgoing(peerId, stream, kind); });
  }
  function stopBroadcastStream(kind){
    Object.keys(sigConns).forEach(function(k){
      var parts = k.split("|");
      if (parts[1] === kind && parts[2] === "out") closeSig(k);
    });
    roomSend({ type: "stream-stop", kind: kind });
  }
  /* Receiver side + answers + ICE, all keyed by (sender, kind). ICE
     candidates carry their flow (offer/answer) so each lands on the right
     connection, and any that arrive early are buffered — never dropped —
     and flushed as soon as that connection's remote description is set. */
  function handleSignal(d){
    var inKey = sigKey(d.from, d.kind, "in");
    var outKey = sigKey(d.from, d.kind, "out");
    if (d.sig === "offer"){
      if (!iceReady){ pendingOffers.push(d); return; }
      closeSig(inKey);
      var pc = newPeerConn(inKey);
      pc.onicecandidate = function(ev){
        if (ev.candidate) sendSignal(d.from, d.kind, "ice", { candidate: ev.candidate.toJSON(), flow: "answer" });
      };
      pc.ontrack = function(ev){
        var stream = (ev.streams && ev.streams[0]) || new MediaStream([ev.track]);
        attachRemoteStream(d.from, d.kind, stream, d.name);
      };
      pc.onconnectionstatechange = function(){
        if (pc.connectionState === "failed" || pc.connectionState === "disconnected"){
          if (d.kind === "share" && remoteSrc.share === d.from) clearRemoteKind("share", d.from);
          maybeAutoWant(d.kind, d.from);
        }
      };
      pc.setRemoteDescription(new RTCSessionDescription(d.sdp)).then(function(){
        flushIce(inKey, pc);
        return pc.createAnswer();
      }).then(function(ans){
        ans.sdp = tuneOpusSdp(ans.sdp);
        return pc.setLocalDescription(ans);
      }).then(function(){
        sendSignal(d.from, d.kind, "answer", { sdp: pc.localDescription });
      }).catch(function(){});
      return;
    }
    if (d.sig === "answer"){
      var opc = sigConns[outKey];
      if (opc && d.sdp){
        opc.setRemoteDescription(new RTCSessionDescription(d.sdp)).then(function(){
          flushIce(outKey, opc);
        }).catch(function(){});
      }
      return;
    }
    if (d.sig === "ice" && d.candidate){
      addIce(d.flow === "answer" ? outKey : inKey, d.candidate);
    }
  }
    /* FS-BATCH1: one tile per colleague. attachRemoteStream used to keep a
     SINGLE remoteCamStream / remoteAudio — the last colleague replaced
     the previous one. Now every peer gets their own tile (video + audio
     + name + mic state) in #remoteTiles, and the stage keeps only the
     FIRST active screen share (others are listed, not lost). */
  /* FS-BATCH1: peers are keyed by their company-server id on the WS
     transport but by their clientId on the BroadcastChannel transport,
     and a relayed message names the sender by clientId. peerKeyFor
     resolves either id to the map key; tileFor resolves either to the
     video tile. Without this, mic/hand/reaction updates for WS peers
     silently miss (peers[cid] is undefined when the key is the sid). */
  function peerKeyFor(from){
    if (!from) return "";
    if (peers[from]) return from;
    var k;
    for (k in peers){ if (peers[k].cid === from || peers[k].sid === from) return k; }
    return from;
  }
  function tileFor(from){
    if (remotePeers[from]) return remotePeers[from];
    var key = peerKeyFor(from);
    return remotePeers[key] || null;
  }
  function remotePeerName(sid){
    if (peers[sid] && peers[sid].name) return peers[sid].name;
    var k;
    for (k in peers){ if (peers[k].sid === sid && peers[k].name) return peers[k].name; }
    return 'زميلك';
  }
  function ensureRemoteTile(sid, who){
    var t = remotePeers[sid];
    if (t) { if (who && t.name !== who){ t.name = who; t.nameEl.textContent = who; } return t; }
    var box = $('remoteTiles');
    var el = document.createElement('div');
    el.className = 'tile remote audio-only';
    el.dataset.sid = sid;
    var v = document.createElement('video');
    v.autoplay = true; v.playsInline = true; v.muted = true; /* audio only via the single audio element — no duplicate/echo path */
    var av = document.createElement('div');
    av.className = 'avatar-big';
    av.textContent = (who || '؟').trim().charAt(0) || '؟';
    var a = document.createElement('audio');
    a.autoplay = true; a.playsInline = true;
    var nm = document.createElement('div');
    nm.className = 'tname';
    var micIc = document.createElement('span'); micIc.className = 'mic-ic'; micIc.innerHTML = MIC_SVG_OFF;
    var nmTx = document.createElement('span'); nmTx.textContent = who || 'مشارك';
    nm.appendChild(micIc); nm.appendChild(nmTx);
    var noHearBtn = document.createElement('button'); noHearBtn.type = 'button'; noHearBtn.className = 'no-hear-btn'; noHearBtn.textContent = 'لا أسمعه'; noHearBtn.title = 'إصلاح صوت هذا المشارك فقط';
    noHearBtn.addEventListener('click', function(ev){ ev.stopPropagation(); repairPeerAudio(sid, false); });
    nm.appendChild(noHearBtn);
    var sizeBtn=document.createElement('button'); sizeBtn.className='tile-size-btn'; sizeBtn.type='button'; sizeBtn.textContent='⤢'; sizeBtn.title=fsmT("mtg.tileSize","تكبير أو تصغير النافذة"); sizeBtn.setAttribute('aria-label',sizeBtn.title);
    var resize=document.createElement('span'); resize.className='tile-resize'; resize.setAttribute('aria-hidden','true');
    el.appendChild(v); el.appendChild(av); el.appendChild(a); el.appendChild(sizeBtn); el.appendChild(resize); el.appendChild(nm);
    if (box) box.appendChild(el);
    t = { name: who || 'مشارك', camStream: null, micStream: null, el: el, videoEl: v, audioEl: a, nameEl: nmTx, micEl: micIc, avatarEl: av };
    remotePeers[sid] = t;
    initTileResize(el);
    updateMediaState();
    return t;
  }
  function updateRemoteTileMic(sid){
    var t = remotePeers[sid]; if (!t) return;
    var p = peers[sid] || {};
    var open = !!p.mic;
    t.micEl.innerHTML = open ? MIC_SVG_ON : MIC_SVG_OFF;
    t.micEl.className = 'mic-ic ' + (open ? 'mic-on' : 'mic-muted');
    t.micEl.title = open ? fsmT("mtg.micOpen", "المايك مفتوح") : fsmT("mtg.micMuted", "المايك مكتوم");
    t.el.classList.toggle('is-muted', !open);
  }
  function updateRemoteTileHand(sid){
    var t = remotePeers[sid]; if (!t) return;
    var old = t.el.querySelector('.hand-badge');
    if (old) old.remove();
    var p = peers[sid] || {};
    if (p.hand){
      var b = document.createElement('span');
      b.className = 'hand-badge'; b.innerHTML = '<span aria-hidden="true">✋</span> ' + fsmT("mtg.handBadge", "رافع يده");
      t.el.appendChild(b);
    }
  }
  function removeRemoteTile(sid){
    var t = remotePeers[sid]; if (!t) return;
    if (peerAnalysers[sid]){ if (peerAnalysers[sid].src) { try { peerAnalysers[sid].src.disconnect(); } catch(e){} } delete peerAnalysers[sid]; }
    delete peerQuality[sid]; delete peerSilentStreak[sid]; delete peerAudioRepairAt[sid];
    if (t.videoEl) t.videoEl.srcObject = null;
    if (t.audioEl) t.audioEl.srcObject = null;
    if (t.el && t.el.parentNode) t.el.parentNode.removeChild(t.el);
    delete remotePeers[sid];
    updateMediaState();
  }
  function setStageShare(fromId, stream, who){
    remoteShareStream = stream; remoteSrc.share = fromId;
    var rv = $('remoteVideo');
    rv.srcObject = stream; rv.style.display = 'block';
    var rp = rv.play(); if (rp && rp.catch) rp.catch(function(){});
    var sn = $('stageShareName');
    sn.textContent = who + ' — يشارك الشاشة';
    sn.classList.add('show');
    showTag(who + ' — مشاركة الشاشة');
    say(fsmTf("mtg.s_sharingWho", "<strong>" + esc(who) + "</strong> يشارك شاشته — وصل بث شاشته، جاري إظهار الصورة كاملة على المسرح…", { name: "<strong>" + esc(who) + "</strong>" }));
  }
  function floatReaction(fromId, emoji){
    var t = tileFor(fromId);
    var hostEl = t ? t.el : $('tileMyCam');
    if (!hostEl) return;
    var f = document.createElement('span');
    f.className = 'react-float'; f.textContent = emoji || '👍';
    hostEl.appendChild(f);
    setTimeout(function(){ f.remove(); }, 2100);
  }
  function attachRemoteStream(fromId, kind, stream, fromName){
    var who = fromName || remotePeerName(fromId);
    if (kind === 'share'){
      shareSources[fromId] = stream;
      if (!remoteShareStream || remoteSrc.share === fromId) setStageShare(fromId, stream, who);
      updateMediaState();
      refreshShareWait();
      return;
    }
    var tile = ensureRemoteTile(fromId, who);
    if (kind === 'cam'){
      tile.camStream = stream;
      tile.videoEl.srcObject = stream;
      var cp = tile.videoEl.play(); if (cp && cp.catch) cp.catch(function(){});
      tile.el.classList.remove('audio-only');
      if (!remoteSrc.cam) remoteSrc.cam = fromId;
      say(fsmTf("mtg.s_camOnWho", "<strong>" + esc(who) + "</strong> شغّل كاميرته — صورته ظاهرة لديك الآن في بلاطة وحدها مكتوب عليها اسمه.", { name: "<strong>" + esc(who) + "</strong>" }));
    } else if (kind === 'mic'){
      tile.micStream = stream;
      tile.audioEl.muted = false; tile.audioEl.volume = 1;
      if (tile.audioEl.srcObject !== stream) tile.audioEl.srcObject = stream;
      var ap = tile.audioEl.play(); if (ap && ap.catch) ap.catch(function(){});
      if (!remoteSrc.mic) remoteSrc.mic = fromId;
      startPeerLevel(fromId, stream);
      say(fsmTf("mtg.s_micOnWho", "<strong>" + esc(who) + "</strong> شغّل مايكه — صوته يصلك في الغرفة نفسها.", { name: "<strong>" + esc(who) + "</strong>" }));
    }
    updateMediaState();
  }
    function clearRemoteKind(kind, fromId){
    if (kind === 'share'){
      delete shareSources[fromId];
      if (remoteSrc.share === fromId){
        var next = Object.keys(shareSources)[0];
        if (next){ setStageShare(next, shareSources[next], remotePeerName(next)); }
        else {
          remoteShareStream = null; remoteSrc.share = '';
          var rv = $('remoteVideo'); if (rv){ rv.srcObject = null; rv.style.display = 'none'; }
          var sn = $('stageShareName'); if (sn) sn.classList.remove('show');
        }
      }
    } else {
      var tile = fromId ? remotePeers[fromId] : null;
      if (tile){
        if (kind === 'cam'){ tile.camStream = null; tile.videoEl.srcObject = null; tile.el.classList.add('audio-only'); }
        if (kind === 'mic'){ tile.micStream = null; if (tile.audioEl) tile.audioEl.srcObject = null; if (peerAnalysers[fromId]) delete peerAnalysers[fromId]; }
        /* keep tile (avatar) so images don't vanish; removed on peer-left */
      } else if (kind === 'mic'){ remoteSrc.mic = ''; }
      if (kind === 'cam' && remoteSrc.cam === fromId) remoteSrc.cam = '';
    }
    updateMediaState();
    refreshShareWait();
  }
    function clearRemoteMedia(){
    Object.keys(remotePeers).forEach(function(id){ removeRemoteTile(id); });
    shareSources = {};
    remoteShareStream = null; remoteCamStream = null;
    remoteSrc = { share: '', cam: '', mic: '' };
    var rv = $('remoteVideo'); if (rv){ rv.srcObject = null; rv.style.display = 'none'; }
    var sn2 = $('stageShareName'); if (sn2) sn2.classList.remove('show');
    var sw = $('shareWait'); if (sw) sw.classList.remove('show');
    shareWaitSince = 0; shareWaitPeer = '';
  }
  /* The waiting state for a colleague's screen: shown by name while a share
     is announced (or its signal arrived) but no actual frames have rendered
     yet — and it actively asks the sender to re-push instead of sitting
     silent forever, which was the reported "stuck on waiting" bug. */
  function refreshShareWait(){
    var el = $("shareWait");
    if (!el) return;
    var now = Date.now();
    var sharerId = "", sharerName = "";
    Object.keys(peers).forEach(function(id){
      if (peers[id].sharing && !sharerId){ sharerId = id; sharerName = peers[id].name || "زميلك"; }
    });
    var rv = $("remoteVideo");
    var framesOk = !!(remoteShareStream && rv && rv.videoWidth > 0);
    if (framesOk){
      if (el.classList.contains("show")) say(fsmTf("mtg.s_shareArrived", "وصلت الشاشة. صورة شاشة " + esc(sharerName || "زميلك") + " ظاهرة لديك الآن كاملة وواضحة على المسرح.", { name: esc(sharerName || "زميلك") }));
      el.classList.remove("show");
      shareWaitSince = 0; shareWaitPeer = "";
      return;
    }
    if (!sharerId && !remoteShareStream){
      el.classList.remove("show");
      shareWaitSince = 0; shareWaitPeer = "";
      return;
    }
    shareWaitPeer = sharerId || remoteSrc.share;
    if (!shareWaitSince) shareWaitSince = now;
    if (remoteShareStream){
      $("shareWaitTitle").textContent = fsmT("mtg.swSignalTitle", "وصلت إشارة الشاشة لكن الصورة لم تظهر بعد…");
      $("shareWaitText").textContent = fsmT("mtg.swSignalText", "الاتصال والمؤشر واصلان، لكن فريمات الشاشة نفسها لم تصل بعد. جاري طلب إعادة الإرسال تلقائيًا — أو اضغط الزر الآن. إذا تكررت، اطلب من زميلك إيقاف المشاركة وإعادتها، وتأكدوا أن الشبكة مستقرة.");
    } else {
      $("shareWaitTitle").textContent = fsmTf("mtg.swWaitTitle", (sharerName || "زميلك") + " يشارك شاشته الآن — بانتظار وصول الصورة…", { name: (sharerName || "زميلك") });
      $("shareWaitText").textContent = fsmT("mtg.swWaitText", "وصل إعلان المشاركة والمؤشر يتحرك، لكن بث الشاشة نفسه لم يصل بعد. جاري طلب إعادة الإرسال تلقائيًا — أو اضغط الزر الآن.");
    }
    el.classList.add("show");
    if (now - shareWaitSince > 3500) maybeAutoWant("share", shareWaitPeer);
  }
  function addSystemMsg(text){
    var d = document.createElement("div"); d.className = "msg";
    var b = document.createElement("b"); b.textContent = fsmT("chat.sysName", "النظام");
    d.appendChild(b); d.appendChild(document.createTextNode(text));
    $("chatLog").appendChild(d); $("chatLog").scrollTop = $("chatLog").scrollHeight;
  }
  var chatHistory = [];
  function addChatMsg(name, text, mine){
    chatHistory.push({ name: name, text: text, at: Date.now() });
    if (chatHistory.length > 300) chatHistory = chatHistory.slice(-300);
    var d = document.createElement("div"); d.className = "msg";
    var b = document.createElement("b"); b.textContent = mine ? name + fsmT("mtg.youSuffix", " — أنت") : name;
    d.appendChild(b); d.appendChild(document.createTextNode(text));
    $("chatLog").appendChild(d); $("chatLog").scrollTop = $("chatLog").scrollHeight;
    if (!mine) markChatUnread();
  }
  window.addEventListener("beforeunload", function(){ roomSend({ type: "leave" }); });

  /* ---------- FS-UI3-STEP1: landing <-> dashboard separation ----------
     The public landing (lobbyView) shows login + explanation ONLY. The
     Workspace lives in dashboardView and is shown only after entry with
     name + email. No Workspace data is fetched or rendered before entry —
     workspace.js gates its boot behind window.__fsmWorkspace.enter(). */
  function hideDashboard(){ var d = $("dashboardView"); if (d) d.classList.add("hidden"); }
  function showDashboard(){
    setScreen("dashboard");
    var nm = user.name || "";
    var av = $("dashUserAvatar"); if (av){ av.textContent = nm.trim().charAt(0) || "؟"; paintAvatar(av, nm); }
    var un = $("dashUserName"); if (un) un.textContent = nm || "ضيف";
    try { if (window.__fsmWorkspace && window.__fsmWorkspace.enter) window.__fsmWorkspace.enter(); } catch (e) {}
    window.scrollTo(0, 0);
  }
  function showLanding(){
    setScreen("landing");
    window.scrollTo(0, 0);
  }
  function logoutToLanding(){
    try { if (window.__fsmWorkspace && window.__fsmWorkspace.leave) window.__fsmWorkspace.leave(); } catch (e) {}
    showLanding();
  }
  function openWorkspaceFromLanding(){
    unlockAudio();
    var name = $("inName").value.trim();
    var email = $("inEmail").value.trim();
    var okName = fieldValid($("fName"), name.length >= 2);
    var okEmail = fieldValid($("fEmail"), /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
    if (!(okName && okEmail)) return;
    user.name = name; user.email = email;
    var prevRoom = "";
    try { var prev = JSON.parse(localStorage.getItem("tfs-identity") || "null"); if (prev && prev.room) prevRoom = prev.room; } catch (e) {}
    try { localStorage.setItem("tfs-identity", JSON.stringify({ name: name, email: email, room: prevRoom })); } catch (e) {}
    showDashboard();
  }

  /* ---------- FS-UI3-STEP3: one screen at a time ----------
     body[data-screen] is the single router (landing|dashboard|project|
     meeting|waiting). CSS enforces that only that screen is visible, so a
     stale class can never leak a second screen. The waiting room is its own
     screen now (waitingView lives at top level, not inside roomView). */
  function setScreen(name){
    document.body.setAttribute("data-screen", name);
    var lv = $("lobbyView"), dv = $("dashboardView"), pv = $("projectView"),
        rv = $("roomView"), wv = $("waitingView");
    if (lv) lv.classList.toggle("hidden", name !== "landing");
    if (dv) dv.classList.toggle("hidden", name !== "dashboard" && name !== "project");
    if (pv) pv.classList.toggle("hidden", name !== "project");
    if (rv) rv.classList.toggle("show", name === "meeting");
    if (wv) wv.classList.toggle("hidden", name !== "waiting");
  }

  /* ---------- FS-UI3-STEP4: side panel tabs + chat unread + empty state ----------
     The side panel (aside) shows ONE tab at a time; the layout only gets its
     340px column while the panel is open (layout.side-open). */
  var sideTabName = "people", unreadChat = 0;
  function sideTabPanels(name){
    return { people: ["peoplePanel"], chat: ["chatPanel"], files: ["filesPanel"], host: ["hostPanel", "permPanel", "hostNotHost"] }[name] || [];
  }
  function setSideTab(name){
    sideTabName = name;
    ["people", "chat", "files", "host"].forEach(function(n){
      var tb = $("sideTab-" + n); if (tb) tb.classList.toggle("active", n === name);
    });
    ["peoplePanel", "chatPanel", "filesPanel", "hostPanel", "permPanel", "hostNotHost"].forEach(function(id){
      var el = $(id); if (!el) return;
      el.classList.toggle("tab-hidden", sideTabPanels(name).indexOf(id) === -1);
    });
    if (name === "chat") clearChatUnread();
  }
  function openSideTab(name){
    var layout = $("roomLayout"); if (layout) layout.classList.add("side-open");
    setSideTab(name);
    ["peopleBtn","chatBtn"].forEach(function(id){ var b=$(id); if(b) b.setAttribute("aria-expanded", id === name + "Btn" ? "true" : "false"); });
  }
  function closeSide(){
    var layout = $("roomLayout"); if (layout) layout.classList.remove("side-open");
    ["peopleBtn","chatBtn"].forEach(function(id){ var b=$(id); if(b) b.setAttribute("aria-expanded", "false"); });
  }
  function markChatUnread(){
    unreadChat++;
    ["chatTabDot", "chatBtnDot"].forEach(function(id){ var el = $(id); if (el) el.classList.remove("hidden"); });
  }
  function clearChatUnread(){
    unreadChat = 0;
    ["chatTabDot", "chatBtnDot"].forEach(function(id){ var el = $(id); if (el) el.classList.add("hidden"); });
  }
  function updateEmptyState(){
    var avBox = $("emptyAvatars"), who = $("emptyWho"), codeEl = $("emptyRoomCode");
    if (codeEl && roomCode) codeEl.textContent = roomCode;
    if (!avBox || !who) return;
    var names = [];
    var me = (user && user.name) || "أنت";
    names.push({ name: me, cls: "gold", initial: (me.trim().charAt(0) || "؟"), status: handRaised ? fsmT("mtg.handBadge","رافع يده") : (shareStream ? fsmT("mtg.seatSharing","يشارك الشاشة") : (camStream ? fsmT("mtg.seatCam","الكاميرا تعمل") : fsmT("mtg.seatYou","أنت"))), hand: handRaised });
    Object.keys(peers || {}).forEach(function(id){
      var p = peers[id] || {};
      var nm = p.name || "مشارك";
      names.push({ name: nm, cls: peerColor(id), initial: (nm.trim().charAt(0) || "؟"), status: p.hand ? fsmT("mtg.handBadge","رافع يده") : (p.sharing ? fsmT("mtg.seatSharing","يشارك الشاشة") : (p.cam ? fsmT("mtg.seatCam","الكاميرا تعمل") : fsmT("mtg.seatPresent","حاضر"))), hand: !!p.hand });
    });
    var total = names.length;
    avBox.innerHTML = "";
    names.slice(0, 10).forEach(function(n, i){
      var seat = document.createElement("span");
      seat.className = "office-seat seat-" + i + (n.hand ? " omap-hand" : "");
      var s = document.createElement("span");
      s.className = "av " + n.cls; s.textContent = n.initial;
      var nmEl = document.createElement("span"); nmEl.className = "seat-name"; nmEl.textContent = n.name;
      var stEl = document.createElement("span");
      stEl.className = "seat-status" + (n.hand ? " st-hand" : "");
      stEl.innerHTML = (n.hand ? '<span aria-hidden="true">✋</span> ' : '<span class="st-dot" aria-hidden="true"></span>') + n.status;
      seat.appendChild(s); seat.appendChild(nmEl); seat.appendChild(stEl);
      avBox.appendChild(seat);
    });
    var isEn = document.documentElement.lang === "en";
    var labelNames = names.slice(0, 3).map(function(n){ return n.name; });
    if (total <= 1){
      who.textContent = fsmT("mtg.emptyWhoAlone", "أنت وحدك في الغرفة الآن — أرسل الرمز لزميلك لينضم.");
    } else if (total <= 3){
      who.textContent = fsmTf("mtg.emptyWho", labelNames.join("، ") + " في الغرفة", { names: labelNames.join(isEn ? ", " : "، ") });
    } else {
      who.textContent = fsmTf("mtg.emptyWhoMore", labelNames.join("، ") + " و" + (total - 3) + " آخرون في الغرفة", { names: labelNames.join(isEn ? ", " : "، "), more: total - 3 });
    }
  }

  /* ---------- join flow ---------- */
  function fieldValid(fieldEl, ok){ fieldEl.classList.toggle("invalid", !ok); return ok; }
  function enterRoom(name, email, code, opts){
    unlockAudio(); // FS-BELLFIX: still inside the join gesture call stack
    var _fromScreen = document.body.getAttribute("data-screen") || "landing";
    meetingReturn = {
      screen: (opts && opts.returnTo) || (opts && opts.projectId ? "project" : (_fromScreen === "dashboard" || _fromScreen === "project" ? _fromScreen : "landing")),
      projectId: (opts && (opts.returnProjectId || opts.projectId)) || ""
    };
    if (opts && opts.projectId) activeProjectId = opts.projectId; // FS-BATCH2
    if (!(opts && opts.skipSync)){ selfEntryBellPlayed = false; audioBlockedHintShown = false; }
    user.name = name; user.email = email; roomCode = normalizeCode(code) || String(code || "").toUpperCase();
    /* Remember who I am, so the companion pop-out can rejoin the same room
       without asking for name/email again. */
    try { localStorage.setItem("tfs-identity", JSON.stringify({ name: name, email: email, room: roomCode })); } catch(e){}
    var prc = $("popoutRoomCode"); if (prc) prc.textContent = roomCode;
    /* Put the room in the address bar, so the link the user copies from now on
       carries this exact room and opens the same room on the other device. */
    try {
      var qs2 = new URLSearchParams(window.location.search || "");
      qs2.set("room", roomCode);
      window.history.replaceState(null, "", "?" + qs2.toString());
    } catch(e){}
    var initial = name.trim().charAt(0) || "؟";
    $("userAvatar").textContent = initial; paintAvatar($("userAvatar"), name);
    $("meAvatar").textContent = initial; paintAvatar($("meAvatar"), name);
    $("userChipName").textContent = name; var _uc2=$("userChipName2"); if(_uc2)_uc2.textContent=name; var _ua2=$("userAvatar2"); if(_ua2){_ua2.textContent=initial; paintAvatar(_ua2,name);}
    $("meName").textContent = name + fsmT("mtg.youSuffix", " — أنت");
    $("myPtrTag").textContent = name + fsmT("mtg.youPointing", " — أنت تأشّر");
    $("roomCodeChip").textContent = roomCode;
    var _ac=$("aloneCode"); if(_ac)_ac.textContent = roomCode;
    var _erc = $("emptyRoomCode"); if (_erc) _erc.textContent = roomCode;
    var _tc2 = $("topCount"); if (_tc2) _tc2.textContent = "1/" + MAX_PARTICIPANTS;
    updateEmptyState();
    $("myCamName").textContent = name + fsmT("mtg.youSuffix", " — أنت");
    $("myCamAvatar").textContent = initial;
    $("waitHint").textContent = fsmTf("ppl.waitHintCode", "شارك رمز الغرفة " + roomCode + " مع زميلك حتى يدخل من جهازه — يظهر هنا فور انضمامه.", { code: roomCode });
    if (testStream){
      testStream.getTracks().forEach(function(t){ t.stop(); }); testStream = null;
      var tv = $("testVideo"); tv.srcObject = null; tv.style.display = "none";
      $("testCamBtn").textContent = fsmT("entry.testCam", "جرّب الكاميرا قبل الدخول");
    }
    updateMediaState();
    closeSide();
    var _tb = $("toolbar"); if (_tb) _tb.classList.remove("idle");
    setScreen("meeting");
    window.scrollTo(0, 0);
    fitCanvas();
    t0 = Date.now();
    if (timerInt) clearInterval(timerInt);
    timerInt = setInterval(tickTimer, 1000); tickTimer();
    if (opts && opts.skipSync){
      /* Admitted from the waiting room: the socket is already live, so do
         not tear it down — just announce ourselves on it. */
      announcePresence();
    } else {
      setupRoomSync();
    }
    refreshHostUI();
    if (!isCompanion){
      /* FS-BATCH1: mute on entry — the mic starts MUTED (permission is
         asked on the join gesture). If refused, the mic simply stays off
         with a status hint, never a blocking dialog on entry. */
      var _joinMuted = true, _joinCamOff = true;
      try { var _st = JSON.parse(localStorage.getItem("tfs-settings") || "{}");
        if (_st.joinMuted !== undefined) _joinMuted = !!_st.joinMuted;
        if (_st.joinCamOff !== undefined) _joinCamOff = !!_st.joinCamOff; } catch(e){}
      setTimeout(function(){ if (!micStream && !micOn) startMic(_joinMuted, true); }, 300);
      if (!_joinCamOff) setTimeout(function(){ if (!camStream) startCamera(); }, 600);
    }
    say(fsmTf("mtg.s_welcome", "أهلًا بك، " + esc(name) + ". أنت داخل الغرفة " + esc(roomCode) + " وجاري ربطك بها عبر الأجهزة — شارة «المزامنة» فوق تتحول إلى متصلة أول ما يكتمل الربط. أي شخص يفتح الرابط نفسه من موبايله أو كمبيوتره ويدخل بنفس الرمز " + esc(roomCode) + " يدخل هذه الغرفة نفسها، يظهر اسمه بقائمة المشاركين فورًا، وترون شاشات بعضكم وتسمعون بعضكم. اضغط «شارك شاشتك» أو «الكاميرا» أو «المايك» وكلها تصل إلى البقية في اللحظة نفسها.", { name: esc(name), code: esc(roomCode) }));
    addSystemMsg(fsmTf("mtg.sysJoined", "انضم " + name + " إلى الغرفة " + roomCode + ".", { name: name, code: roomCode }));
    fsmHook("room-enter", { projectId: activeProjectId }); // FS-BATCH2: Workspace shows the room's project chip + files
  }
  function tickTimer(){
    if (!t0) return;
    var s = Math.floor((Date.now()-t0)/1000), h = Math.floor(s/3600), m = Math.floor((s%3600)/60), ss = s%60;
    function p(n){ return (n<10?"0":"")+n; }
    var _tt = (h>0 ? p(h)+":" : "") + p(m) + ":" + p(ss);
    $("timer").textContent = _tt;
    var _pt = $("peopleTimer"); if (_pt) _pt.textContent = _tt;
  }
  $("joinForm").addEventListener("submit", function(ev){
    ev.preventDefault();
    unlockAudio(); // FS-BELLFIX: unlock inside the join tap (covers direct join + no-code request)
    var name = $("inName").value.trim();
    var email = $("inEmail").value.trim();
    var code = $("inCode").value.trim();
    var okName = fieldValid($("fName"), name.length >= 2);
    var okEmail = fieldValid($("fEmail"), /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
    if (requestMode){
      /* No-code path (Hasan's rule): the code only addresses the room —
         entry still needs the host's approval. */
      var addr = normalizeCode(code);
      var okAddr = fieldValid($("fCode"), addr.length >= 4);
      if (okName && okEmail && okAddr) requestEntry(name, email, addr);
      return;
    }
    var okCode = fieldValid($("fCode"), normalizeCode(code).length >= 4);
    if (okName && okEmail && okCode) enterRoom(name, email, normalizeCode(code));
  });
  /* Start a new meeting in one tap: the code is generated automatically.
     Joining an existing meeting remains the separate code form above. */
  var startNewMeetingBtn = $("startNewMeetingBtn");
  if (startNewMeetingBtn) startNewMeetingBtn.addEventListener("click", function(){
    unlockAudio(); // unlock inside the tap
    var name = $("inName").value.trim();
    var email = $("inEmail").value.trim();
    var okName = fieldValid($("fName"), name.length >= 2);
    var okEmail = fieldValid($("fEmail"), /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
    if (!okName){ $("inName").focus(); return; }
    if (!okEmail){ $("inEmail").focus(); return; }
    var prev = normalizeCode($("inCode").value);
    var code = genCode();
    var guard = 0;
    while (code === prev && guard++ < 10) code = genCode();
    enterRoom(name, email, code, { returnTo: "landing" });
  });
  /* FS-UI3-STEP1: dashboard navigation + Workspace entry path. */
  var owb = $("openWorkspaceBtn");
  if (owb) owb.addEventListener("click", openWorkspaceFromLanding);
  var dlb = $("dashLogoutBtn");
  if (dlb) dlb.addEventListener("click", logoutToLanding);
  function startMeetingFromDashboard(){
    unlockAudio();
    if (user.name && user.email){ enterRoom(user.name, user.email, genCode(), { returnTo: "dashboard" }); return; }
    showLanding(); var nm = $("inName"); if (nm) nm.focus();
  }
  function joinMeetingByCodeFromDashboard(){
    unlockAudio();
    if (user.name) $("inName").value = user.name;
    if (user.email) $("inEmail").value = user.email;
    requestMode = false;
    $("fCode").style.display = "";
    $("requestHint").classList.add("hidden");
    $("joinSubmitBtn").textContent = fsmT("entry.join", "ادخل الاجتماع");
    $("requestEntryBtn").textContent = fsmT("entry.request", "ليس لديك رمز؟ اطلب الدخول من المضيف");
    showLanding();
    var codeField = $("fCode"), codeInput = $("inCode");
    if (codeField){
      codeField.classList.remove("join-code-highlight");
      void codeField.offsetWidth;
      codeField.classList.add("join-code-highlight");
      window.setTimeout(function(){ codeField.classList.remove("join-code-highlight"); }, 2400);
    }
    window.setTimeout(function(){
      if (codeInput){
        codeInput.scrollIntoView({ block: "center", behavior: "smooth" });
        codeInput.focus();
        codeInput.select();
      }
    }, 60);
  }
  var dnb = $("dashNewMeetingBtn");
  if (dnb) dnb.addEventListener("click", startMeetingFromDashboard);
  var dsb = $("dashStartMeetingBtn");
  if (dsb) dsb.addEventListener("click", startMeetingFromDashboard);
  var djb = $("dashJoinMeetingBtn");
  if (djb) djb.addEventListener("click", joinMeetingByCodeFromDashboard);
  var dpb = $("dashProjectsBtn");
  if (dpb) dpb.addEventListener("click", showDashboard);
  /* Lobby toggle: direct join (I have the code) <-> request entry (no code). */
  $("requestEntryBtn").addEventListener("click", function(){
    unlockAudio(); // FS-BELLFIX
    requestMode = !requestMode;
    $("fCode").style.display = requestMode ? "none" : "";
    $("requestHint").classList.toggle("hidden", !requestMode);
    $("joinSubmitBtn").textContent = fsmT(requestMode ? "entry.requestBtn" : "entry.join", requestMode ? "اطلب الدخول" : "ادخل الاجتماع");
    $("requestEntryBtn").textContent = fsmT(requestMode ? "entry.requestBack" : "entry.request", requestMode ? "رجوع — لديّ الرمز، أريد الدخول مباشرة" : "ليس لديك رمز؟ اطلب الدخول من المضيف");
    if (requestMode) $("inName").focus();
  });
  $("waitingCancelBtn").addEventListener("click", cancelWaiting);
  /* FS-POPOUT-2026-12-02: companion auto-join. With a stored identity the
     pop-out joins straight into the room (no lobby); without one, the lobby
     stays visible with the room code prefilled from the link, and the user
     joins once with name/email. */
  (function popoutAutoJoin(){
    if (!isCompanion) return;
    var code = normalizeCode(urlParams.get("room") || urlParams.get("code") || "");
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem("tfs-identity") || "null"); } catch(e){}
    if (code && saved && saved.name && saved.email){
      enterRoom(saved.name, saved.email, code);
      setPointer(true);
    }
  })();
  ["inName","inEmail","inCode"].forEach(function(id){
    $(id).addEventListener("input", function(){ $(id).closest(".field").classList.remove("invalid"); });
  });
  $("linkJoinBtn").addEventListener("click", function(){
    unlockAudio(); // FS-BELLFIX: unlock inside the tap
    var v = $("inLink").value.trim();
    var found = "";
    var qm = v.match(/[?&](?:room|code)=([A-Za-z0-9-]+)/i);
    if (qm) found = qm[1];
    if (!found){
      var fm = v.match(/FS[-\s]?[0-9٠-٩۰-۹]{4,}/i);
      if (fm) found = fm[0];
    }
    var norm = normalizeCode(found);
    if (norm){
      $("inCode").value = norm;
      $("fCode").classList.remove("invalid");
      $("inName").focus();
      document.querySelector(".entry-card").scrollIntoView({ behavior: "smooth", block: "center" });
    } else {
      $("inLink").style.borderColor = "var(--danger)";
      setTimeout(function(){ $("inLink").style.borderColor = ""; }, 1600);
    }
  });

  /* ---------- FS-BATCH1: host UI + waiting room helpers ----------
     Host authority lives in ONE place on the client too (refreshHostUI /
     sendHostCmd); the server re-checks every command (server.js
     handleHostCmd), so a tampered client cannot mute/kick anyone. */
  function refreshHostUI(){
    var hp = $("hostPanel");
    if (hp) hp.classList.toggle("hidden", !isHost);
    var mb = $("meHostBadge");
    if (mb) mb.classList.toggle("hidden", !isHost);
    var hs = $("hostState");
    if (hs) hs.textContent = isHost ? fsmT("mtg.hostState", "المضيف — متصل من هذا الجهاز") : fsmT("ppl.connected", "متصل من هذا الجهاز");
    var hnh = $("hostNotHost"); if (hnh) hnh.classList.toggle("hidden", isHost);
  }
  function sendHostCmd(cmd, to){
    if (!isHost){ say(fsmT("mtg.hostOnly", "هذه الصلاحية للمضيف فقط.")); return; }
    wsSend({ type: "host-cmd", cmd: cmd, to: to || undefined });
  }
  function renderWaitingList(){
    var list = $("waitingList"); if (!list) return;
    var ids = Object.keys(waitingList);
    var wc = $("waitingCount"); if (wc) wc.textContent = String(ids.length);
    var htc = $("hostTabCount"); if (htc){ htc.textContent = String(ids.length); htc.classList.toggle("hidden", !ids.length); }
    var _mb = $("moreBtn"); if (_mb) _mb.classList.toggle("has-waiting", ids.length > 0);
    list.innerHTML = "";
    if (!ids.length){
      var p = document.createElement("p"); p.className = "hint";
      p.textContent = fsmT("host.waitEmpty", "لا يوجد أحد بانتظار الدخول حاليًا.");
      list.appendChild(p);
      return;
    }
    ids.forEach(function(id){
      var w = waitingList[id];
      var row = document.createElement("div"); row.className = "waiting-item";
      var av = document.createElement("div"); av.className = "avatar gray";
      av.textContent = (w.name || "؟").trim().charAt(0) || "؟";
      var meta = document.createElement("div"); meta.className = "meta";
      var b = document.createElement("b"); b.textContent = w.name || "مشارك";
      var sp = document.createElement("span"); sp.textContent = (w.email || "") + (w.full ? " · الغرفة ممتلئة — يُقبل عند فراغ مكان" : " · يطلب الدخول بدون رمز");
      meta.appendChild(b); meta.appendChild(sp);
      var ok = document.createElement("button"); ok.className = "mini-btn"; ok.type = "button";
      ok.textContent = "قبول"; ok.dataset.wact = "admit"; ok.dataset.wid = id;
      var no = document.createElement("button"); no.className = "mini-btn danger-mini"; no.type = "button";
      no.textContent = "رفض"; no.dataset.wact = "decline"; no.dataset.wid = id;
      row.appendChild(av); row.appendChild(meta); row.appendChild(ok); row.appendChild(no);
      list.appendChild(row);
    });
  }
  function addWaitingItem(peer, full){
    waitingList[peer.id] = { name: peer.name || "مشارك", email: peer.email || "", full: !!full };
    renderWaitingList();
  }
  function removeWaitingItem(id){
    if (waitingList[id]){ delete waitingList[id]; renderWaitingList(); }
  }
  function showWaitingView(msg, isFull){
    var wv = $("waitingView"); if (!wv) return;
    $("waitingTitle").textContent = fsmT(isFull ? "wait.full" : "wait.title", isFull ? "الغرفة ممتلئة…" : "بانتظار موافقة المضيف…");
    $("waitingText").textContent = msg || fsmT("wait.text", "أرسلنا طلب دخولك إلى مضيف الغرفة. ابقَ هنا — أول ما يوافق تدخل الاجتماع مباشرة.");
    var wrc = $("waitingRoomCode"); if (wrc) wrc.textContent = roomCode || "";
    setScreen("waiting");
  }
  function hideWaitingView(){
    var wv = $("waitingView"); if (wv) wv.classList.add("hidden");
  }
  function cancelWaiting(){
    selfEntryBellPlayed = false; audioBlockedHintShown = false; // FS-BELLFIX
    hideWaitingView();
    stopMeshRoom();
    roomCode = ""; mediaDegrade = 0; poorStreak = 0; goodStreak = 0; statsPrev = {}; if (audioOnlyMode) setAudioOnly(false, true);
    setScreen("landing");
    window.scrollTo(0, 0);
  }
  function handleAdmitted(d){
    unlockAudio(); // FS-BELLFIX: attempt resume even though this is a server event
    wsServerId = d.id; wsJoined = true;
    isHost = false; hostId = d.hostId || ""; configToken = d.configToken || "";
    (d.peers || []).forEach(function(p){ upsertServerPeer(p.id, p.name, true, p); });
    hideWaitingView();
    selfEntryBellPlayed = true; // FS-BELLFIX: this ring IS the self-entry chime — 'joined' must not ring a second one
    playBell("join");
    showToast(fsmT("mtg.t_admitted", "وافق المضيف على دخولك — أهلًا بك في الغرفة"));
    enterRoom(user.name, user.email, roomCode, { skipSync: true });
    loadIceConfig().then(function(){ pushMyStreamsToAll(); });
  }
  /* Request entry (no-code path): connect the signalling socket ONLY —
     no BroadcastChannel presence, no media — until the host admits us. */
  function requestEntry(name, email, code){
    unlockAudio(); // FS-BELLFIX: called synchronously from the join submit
    user.name = name; user.email = email;
    roomCode = normalizeCode(code) || "";
    try { localStorage.setItem("tfs-identity", JSON.stringify({ name: name, email: email, room: roomCode })); } catch (e) {}
    pendingJoinRequest = true;
    meshActive = true;
    wsBackoff = 1000;
    setSyncStatus(false, "جاري إرسال طلب الدخول إلى المضيف…");
    connectWs();
    showWaitingView("أرسلنا طلب دخولك إلى مضيف الغرفة. ابقَ هنا — أول ما يوافق تدخل الاجتماع مباشرة.", false);
  }

  /* ---------- lobby camera test ---------- */
  $("testCamBtn").addEventListener("click", function(){
    var vid = $("testVideo"), st = $("testStatus"), btn = $("testCamBtn");
    if (testStream){
      testStream.getTracks().forEach(function(t){ t.stop(); }); testStream = null;
      vid.srcObject = null; vid.style.display = "none";
      btn.textContent = fsmT("entry.testCam", "جرّب الكاميرا قبل الدخول");
      st.textContent = fsmT("cam.off", "أُغلقت الكاميرا.");
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){
      st.textContent = fsmT("cam.unavailable", "الكاميرا غير متاحة في هذه النافذة — المتصفح أو الإطار المدمج يمنعها. افتح رابط الأداة في متصفح Chrome أو Edge بنافذة كاملة وحاول مجددًا.");
      return;
    }
    st.textContent = fsmT("cam.asking", "جارٍ طلب إذن الكاميرا… اضغط «سماح» في النافذة التي تظهر الآن.");
    var req;
    try { req = navigator.mediaDevices.getUserMedia({ video: true, audio: false }); }
    catch(err){ st.textContent = fsmT("cam.blocked", "تعذّر طلب الكاميرا من هذه النافذة قبل وصوله إلى المتصفح. افتح رابط الأداة في متصفح Chrome مباشرة وحاول مجددًا."); return; }
    Promise.resolve(req).then(function(stream){
      testStream = stream; vid.srcObject = stream; vid.style.display = "block";
      var p = vid.play(); if (p && p.catch) p.catch(function(){});
      btn.textContent = fsmT("entry.testCamStop", "إيقاف التجربة");
      st.innerHTML = fsmT("cam.workingHtml", "<strong>الكاميرا تعمل — صورتك ظاهرة أعلاه.</strong> داخل الغرفة اضغط زر «الكاميرا» وستعمل بالطريقة نفسها.");
    }).catch(function(err){
      var n = err && err.name ? err.name : "";
      st.textContent = (n === "NotAllowedError" || n === "SecurityError")
        ? fsmT("cam.denied", "رُفض إذن الكاميرا، أو منعت النافذة المدمجة ظهور الطلب. افتح رابط الأداة في متصفح Chrome مباشرة، واسمح بالكاميرا من أيقونة القفل بجانب شريط العنوان، ثم حاول مجددًا.")
        : fsmT("cam.failed", "لم تعمل الكاميرا") + ". " + fsmT("cam.failedHint", "تأكد أنها ليست مشغولة بتطبيق آخر، أو افتح الرابط في Chrome وحاول مرة أخرى.");
    });
  });

  function leaveRoom(opts){
    teardownRoomSync(true);
    stopAllMedia();
    clearRemoteMedia();
    if (stageCard) stageCard.classList.remove("theatre");
    if (timerInt) clearInterval(timerInt); t0 = null; $("timer").textContent = "00:00";
    var _pc2 = $("partCount"); if (_pc2) _pc2.textContent = "1";
    var _tc3 = $("topCount"); if (_tc3) _tc3.textContent = "1/" + MAX_PARTICIPANTS;
    closeSide(); clearChatUnread();
    if ($("peersList")) $("peersList").innerHTML = "";
    var wr = $("waitingRow"); if (wr) wr.style.display = "flex";
    setSyncStatus(false, "غير متصل");
    try {
      var qs3 = new URLSearchParams(window.location.search || "");
      qs3.delete("room");
      var rest3 = qs3.toString();
      window.history.replaceState(null, "", rest3 ? "?" + rest3 : window.location.pathname);
    } catch(e){}
    roomCode = "";
    activeProjectId = ""; // FS-BATCH2
    isHost = false; hostId = ""; handRaised = false; micMuted = false; hostMuted = false;
    selfEntryBellPlayed = false; audioBlockedHintShown = false; // FS-BELLFIX
    waitingList = {};
    var _toasts = $("toasts"); if (_toasts) _toasts.innerHTML = "";
    hideWaitingView();
    refreshHostUI();
    var _dest = (opts && opts.returnTo) || meetingReturn.screen || "landing";
    var _destProject = (opts && (opts.returnProjectId || opts.projectId)) || meetingReturn.projectId || "";
    meetingReturn = { screen: "landing", projectId: "" };
    fsmHook("room-leave", {}); // FS-BATCH2: Workspace hides the room files panel
    if (_dest === "project" && _destProject && window.__fsmWorkspace && window.__fsmWorkspace.openProject){
      window.__fsmWorkspace.openProject(_destProject);
    } else if (_dest === "dashboard" || _dest === "project"){
      showDashboard();
    } else {
      setScreen("landing");
    }
    window.scrollTo(0, 0);
  }
  /* FS-ORGANIZE: menus anchor to their own button (fixed, clamped to the
     viewport) and shift/shrink so they never cover the presenter window
     or its pointer area. Before: More opened as a centred bottom sheet
     and Details at a fixed corner, both over the stage/presenter. */
  function anchorMenu(el, btn, place){
    if (!el || !btn) return;
    var br = btn.getBoundingClientRect(), vw = window.innerWidth, vh = window.innerHeight;
    el.style.maxHeight = "";
    var w = el.offsetWidth, h = el.offsetHeight;
    var rtl = document.documentElement.dir === "rtl";
    var left = rtl ? br.right - w : br.left;
    if (place === "above") left = br.right - w;
    left = Math.max(8, Math.min(left, vw - w - 8));
    var top = place === "above" ? br.top - h - 10 : br.bottom + 8;
    top = Math.max(8, Math.min(top, vh - h - 8));
    var pp = $("presenterPanel");
    if (pp && !pp.classList.contains("hidden")){
      var pr = pp.getBoundingClientRect();
      var overlap = left < pr.right && left + w > pr.left && top < pr.bottom && top + h > pr.top;
      if (overlap){
        if (pr.left - w - 10 >= 8) left = pr.left - w - 10;
        else if (pr.right + 10 + w <= vw - 8) left = pr.right + 10;
        else if (pr.top - 16 >= 190){
          el.style.maxHeight = (pr.top - 16) + "px";
          h = el.offsetHeight; top = Math.max(8, pr.top - h - 10);
        } else top = Math.min(vh - h - 8, pr.bottom + 10);
      }
    }
    el.style.left = left + "px"; el.style.top = top + "px";
  }
  (function initRoomInfo(){
    var btn=$("roomInfoBtn"), pop=$("roomInfoPop"); if(!btn||!pop) return;
    btn.addEventListener("click",function(ev){ ev.stopPropagation(); var open=pop.classList.toggle("hidden")===false; btn.setAttribute("aria-expanded",open?"true":"false"); if(open) anchorMenu(pop, btn, "below"); });
    document.addEventListener("click",function(ev){ if(!pop.classList.contains("hidden") && !pop.contains(ev.target)){ pop.classList.add("hidden"); btn.setAttribute("aria-expanded","false"); } });
    document.addEventListener("keydown",function(ev){ if(ev.key==="Escape"){ pop.classList.add("hidden"); btn.setAttribute("aria-expanded","false"); } });
  })();
  function confirmLeave(){
    var dlg = $("leaveConfirm");
    if (!dlg){ if (confirm("هل تريد مغادرة الاجتماع؟")) leaveRoom(); return; }
    dlg.classList.remove("hidden");
    var yes = $("leaveYesBtn"); if (yes) yes.focus();
  }
  (function wireLeaveConfirm(){
    var dlg = $("leaveConfirm"); if (!dlg) return;
    $("leaveNoBtn").addEventListener("click", function(){ dlg.classList.add("hidden"); });
    $("leaveYesBtn").addEventListener("click", function(){ dlg.classList.add("hidden"); leaveRoom(); });
    dlg.addEventListener("click", function(ev){ if (ev.target === dlg) dlg.classList.add("hidden"); });
    document.addEventListener("keydown", function(ev){ if (ev.key === "Escape") dlg.classList.add("hidden"); });
  })();
  $("leaveBtn").addEventListener("click", confirmLeave);

  /* ---------- canvas ---------- */
  function fitCanvas(){
    var r = stage.getBoundingClientRect();
    if (r.width < 4) return;
    var keep = null;
    if (ctx && canvas.width > 2) { keep = document.createElement("canvas"); keep.width = canvas.width; keep.height = canvas.height; var _kctx=keep.getContext("2d"); if(_kctx)_kctx.drawImage(canvas,0,0); }
    canvas.width = Math.round(r.width); canvas.height = Math.round(r.height);
    if (keep && ctx) ctx.drawImage(keep, 0, 0, canvas.width, canvas.height);
  }
  window.addEventListener("resize", function(){ fitCanvas(); layoutPointers(); });

  /* ---------- helpers ---------- */
  /* The presentation surface is the one shared screen both sides point at:
     on the receiver it is the stage (the colleague's share, big); on the
     sharer it is the small "your screen" preview tile. Pointer overlays live
     inside whichever surface is active, and coordinates are normalized to
     the video's actually-displayed rectangle (letterbox-corrected), so a
     pointer lands on the exact same spot of the same screen on both sides,
     in both directions, with the owner's name and color. */
  var pipDrawSegments = [], pipPings = [], pipLoopInt = null, pipLastPointer = null;
  function presenterDrawSegment(d){
    pipDrawSegments.push({ x1:d.from2.x, y1:d.from2.y, x2:d.to.x, y2:d.to.y, at:Date.now() });
    if (pipDrawSegments.length > 400) pipDrawSegments.splice(0, pipDrawSegments.length - 400);
    var wrap = $("presenterShareWrap"), pc = $("presenterDrawCanvas");
    if (!wrap || !pc || !shareStream) return;
    var w = wrap.clientWidth || 0, h = wrap.clientHeight || 0;
    if (!w || !h) return;
    if (pc.width !== w || pc.height !== h){ pc.width = w; pc.height = h; }
    var r = videoRectIn(wrap, $("presenterShareVideo"));
    var pctx = pc.getContext("2d"); if (!pctx) return;
    pctx.strokeStyle = "#ff3b30"; pctx.lineWidth = 2.5; pctx.lineCap = "round"; pctx.lineJoin = "round";
    pctx.beginPath();
    pctx.moveTo(r.left + (d.from2.x || 0) * r.width, r.top + (d.from2.y || 0) * r.height);
    pctx.lineTo(r.left + (d.to.x || 0) * r.width, r.top + (d.to.y || 0) * r.height);
    pctx.stroke();
  }
  function clearPresenterDraw(){
    pipDrawSegments = [];
    var pc = $("presenterDrawCanvas");
    if (pc){ var pctx = pc.getContext("2d"); if (pctx) pctx.clearRect(0, 0, pc.width, pc.height); }
  }
  function pointerHost(){
    /* FS-ZOOM-2026-12-02: pointers live INSIDE #stageInner (the scaled
       layer), so their px coordinates are in the inner box's unscaled
       coordinate system and scale visually with the zoom. */
    if (remoteShareStream) return { box: stageInner, video: $("remoteVideo") };
    if (shareStream){
      var _pp = $("presenterPanel"), _pw = $("presenterShareWrap");
      if (_pp && _pw && !_pp.classList.contains("hidden") && !_pp.classList.contains("collapsed"))
        return { box: _pw, video: $("presenterShareVideo") };
      return { box: $("tileMyShare"), video: shareVideo };
    }
    return { box: stageInner, video: null };
  }
  var remotePointers = {};
  function presenterPtrChip(name, key){
    var chip = $("presenterPtrWho"); if (!chip) return;
    if (name && shareStream){
      chip._key = key || "";
      chip.textContent = "\u{1F449} " + name + " — " + fsmT("mtg.pointing", "يأشّر");
      chip.classList.add("show");
    } else { chip._key = ""; chip.textContent = ""; chip.classList.remove("show"); }
  }

  /* FS-POINTER-ZOOM 2026-12-27: teacher lens. Viewer click/pen -> sharer's
     presenter + PiP zoom to that exact region, named marker persists.
     Why pointing was missed: marker lived only inside the browser panel
     (behind the app being shared) for ~2.6s at small size; PiP needs a
     user click to open. Now: big lens + persistent marker + banner. */
  var ptrZoom = { scale:1, target:1, cx:.5, cy:.5, until:0, marker:null };
  function zoomCrop(cx, cy, scale){
    var w = 1/Math.max(1,scale), h = w;
    var x = Math.max(0, Math.min(1-w, cx - w/2));
    var y = Math.max(0, Math.min(1-h, cy - h/2));
    return { x:x, y:y, w:w, h:h };
  }
  function showPtrLens(name, nx, ny, kind){
    if (!shareStream) return;
    nx = Math.max(0, Math.min(1, nx||0)); ny = Math.max(0, Math.min(1, ny||0));
    ptrZoom.cx = nx; ptrZoom.cy = ny; ptrZoom.target = 2.6;
    ptrZoom.until = Date.now() + 14000;
    ptrZoom.marker = { x:nx, y:ny, name:name||"مشارك", kind:kind||"click", at:Date.now() };
    var wrap = $("presenterShareWrap"); if (!wrap) return;
    var lens = $("ptrLens");
    if (!lens){
      lens = document.createElement("div"); lens.id = "ptrLens"; lens.className = "ptr-lens";
      lens.innerHTML = '<video autoplay playsinline muted></video><div class="ptr-lens-mark"></div><div class="ptr-lens-tag"></div><button type="button" class="ptr-lens-out" title="تصغير العدسة">تصغير ✕</button>';
      wrap.appendChild(lens);
      lens.querySelector(".ptr-lens-out").addEventListener("click", function(ev){ ev.stopPropagation(); hidePtrLens(true); });
    }
    var lv = lens.querySelector("video");
    if (lv.srcObject !== shareStream) lv.srcObject = shareStream;
    if (lv.play) lv.play().catch(function(){});
    lens.classList.add("show");
    lens.querySelector(".ptr-lens-tag").textContent = "👆 " + (name||"مشارك") + " — اضغط هنا";
    positionPtrLens();
    /* persistent marker on the small presenter screen, stays until next/clear */
    var mk = $("ptrMarker");
    if (!mk){ mk = document.createElement("div"); mk.id = "ptrMarker"; mk.className = "ptr-marker"; mk.innerHTML = '<span></span>'; wrap.appendChild(mk); }
    var r = videoRectIn(wrap, $("presenterShareVideo"));
    mk.style.left = (r.left + nx*r.width) + "px"; mk.style.top = (r.top + ny*r.height) + "px";
    mk.querySelector("span").textContent = name || "مشارك";
    mk.classList.add("show");
    clearTimeout(showPtrLens._t);
    showPtrLens._t = setTimeout(function(){ hidePtrLens(false); }, 14000);
  }
  function positionPtrLens(){
    var lens = $("ptrLens"); if (!lens) return;
    var lv = lens.querySelector("video"); if (!lv) return;
    var crop = zoomCrop(ptrZoom.cx, ptrZoom.cy, ptrZoom.target);
    var lw = lens.clientWidth || 260, lh = lens.clientHeight || 160;
    /* inner video scaled so crop fills lens; marker point lands centre-ish */
    lv.style.width = (lw / crop.w) + "px"; lv.style.height = (lh / crop.h) + "px";
    lv.style.left = (-crop.x * lw / crop.w) + "px"; lv.style.top = (-crop.y * lh / crop.h) + "px";
    var mark = lens.querySelector(".ptr-lens-mark");
    if (mark){ mark.style.left = ((ptrZoom.cx-crop.x)/crop.w*100) + "%"; mark.style.top = ((ptrZoom.cy-crop.y)/crop.h*100) + "%"; }
  }
  function hidePtrLens(manual){
    var lens = $("ptrLens"); if (lens) lens.classList.remove("show");
    ptrZoom.target = 1; ptrZoom.until = 0;
    /* marker intentionally persists so sharer still knows the place */
  }
  function clearPtrMarker(){
    ptrZoom.marker = null; hidePtrLens(true);
    var mk = $("ptrMarker"); if (mk) mk.classList.remove("show");
  }
  var _penBounds = null, _penZoomT = null;
  function penZoomSegment(d, name){
    if (!shareStream || !d.from2 || !d.to) return;
    var xs=[d.from2.x,d.to.x], ys=[d.from2.y,d.to.y];
    if (!_penBounds || Date.now()-_penBounds.at > 4000) _penBounds = { x1:Math.min.apply(null,xs), x2:Math.max.apply(null,xs), y1:Math.min.apply(null,ys), y2:Math.max.apply(null,ys), at:Date.now() };
    else { _penBounds.x1=Math.min(_penBounds.x1,xs[0],xs[1]); _penBounds.x2=Math.max(_penBounds.x2,xs[0],xs[1]); _penBounds.y1=Math.min(_penBounds.y1,ys[0],ys[1]); _penBounds.y2=Math.max(_penBounds.y2,ys[0],ys[1]); _penBounds.at=Date.now(); }
    clearTimeout(_penZoomT);
    _penZoomT = setTimeout(function(){
      if (!_penBounds) return;
      var cx=(_penBounds.x1+_penBounds.x2)/2, cy=(_penBounds.y1+_penBounds.y2)/2;
      showPtrLens(name||"مشارك", cx, cy, "pen");
      _penBounds = null;
    }, 650);
  }
  var _ptrAlertAt = 0;
  function alertPointer(name, nx, ny, isClick){
    if (!shareStream) return;
    pipPings.push({ x:nx, y:ny, name:name, at:Date.now(), click:!!isClick });
    if (pipPings.length > 12) pipPings.shift();
    pipLastPointer = { name:name, x:nx, y:ny, at:Date.now() };
    if (isClick) showPtrLens(name, nx, ny, "click");
    var panel = $("presenterPanel");
    if (panel){
      panel.classList.remove("hidden", "collapsed");
      panel.classList.add("presenter-large", "ptr-alert");
      panel.style.width = "min(500px,calc(100vw - 24px))";
      clearTimeout(panel._ptrAlertT);
      panel._ptrAlertT = setTimeout(function(){ panel.classList.remove("ptr-alert"); }, 4000);
    }
    var chip = $("presenterPtrWho");
    if (chip){ chip.textContent = "\u{1F449} " + name + " يؤشر هنا"; chip.classList.add("show", "ptr-badge"); }
    var h = pointerHost();
    if (h.box){
      var r = videoRectIn(h.box, h.video);
      var px = r.left + Math.max(0,Math.min(1,nx||0)) * r.width;
      var py = r.top + Math.max(0,Math.min(1,ny||0)) * r.height;
      spawnPingPx(h.box, px, py, "blue big");
      var fr = document.createElement("div"); fr.className = "ptr-frame";
      fr.style.left = px + "px"; fr.style.top = py + "px";
      h.box.appendChild(fr); setTimeout(function(){ fr.remove(); }, 2600);
    }
    var now = Date.now();
    if (isClick && now - _ptrAlertAt > 2500){
      _ptrAlertAt = now;
      try {
        if (typeof soundsEnabled === "undefined" || soundsEnabled){
          var AC = window.AudioContext || window.webkitAudioContext;
          if (AC){ var ac = alertPointer._ac || (alertPointer._ac = new AC());
            if (ac.state === "suspended") ac.resume();
            var o = ac.createOscillator(), g = ac.createGain();
            o.frequency.value = 880; g.gain.setValueAtTime(0.06, ac.currentTime);
            g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + 0.35);
            o.connect(g); g.connect(ac.destination); o.start(); o.stop(ac.currentTime + 0.36); }
        }
      } catch(e){}
      showToast(name + " يؤشر على شاشتك — شوف النافذة الجانبية");
    }
    layoutPointers();
  }
  function hideRemotePointer(key){
    var el = remotePointers[key];
    if (el){ clearTimeout(el._hideT); el.classList.remove("show"); }
    var chip = $("presenterPtrWho");
    if (chip && chip._key === key) presenterPtrChip(null);
  }
  function showRemotePointer(d){
    var key = String(d.from || d.name || "peer");
    if (d.off){ hideRemotePointer(key); return; }
    var h = pointerHost(); if (!h.box) return;
    var el = remotePointers[key];
    if (!el){
      el = document.createElement("div"); el.className = "ptr mate remote-ptr";
      el.innerHTML = '<div class="head"></div><div class="tag"></div>';
      remotePointers[key] = el;
    }
    if (el.parentNode !== h.box) h.box.appendChild(el);
    var r = videoRectIn(h.box, h.video);
    el.style.left = (r.left + Math.max(0,Math.min(1,d.x||0)) * r.width) + "px";
    el.style.top = (r.top + Math.max(0,Math.min(1,d.y||0)) * r.height) + "px";
    el._nx = Math.max(0,Math.min(1,d.x||0)); el._ny = Math.max(0,Math.min(1,d.y||0));
    el.querySelector(".tag").textContent = (d.name || "زميلك") + " — " + fsmT(d.controlling ? "mtg.controlling" : "mtg.pointing", d.controlling ? "يتحكم" : "يأشّر");
    el.classList.add("show");
    /* Sharer gets a clear named indication in the presenter head too,
       even when the presenter window is collapsed (pointer then sits
       on the share tile). */
    presenterPtrChip(d.name || "زميلك", key);
    pipLastPointer = { name:d.name || "زميلك", x:d.x, y:d.y, at:Date.now() };
    if (shareStream && !showRemotePointer._alerted){ showRemotePointer._alerted = 1; alertPointer(d.name || "زميلك", d.x, d.y, false); setTimeout(function(){ showRemotePointer._alerted = 0; }, 8000); }
    clearTimeout(el._hideT);
    el._hideT = setTimeout(function(){ hideRemotePointer(key); }, 6000);
    /* FS-ORGANIZE: the legacy single #matePtr used to mirror the latest
       pointer as a SECOND identical pointer that never hid and went
       stale on resize/theatre (double pointer in two places). The
       per-person .remote-ptr element is the one true pointer. */
    matePtr.classList.remove("show");
  }
  function videoForBox(box){
    if (!box) return null;
    if (box.id === "presenterShareWrap") return $("presenterShareVideo");
    if (box.id === "tileMyShare") return shareVideo;
    return remoteShareStream ? $("remoteVideo") : null;
  }
  function layoutPointers(){
    var h = pointerHost(); if (!h.box) return;
    /* FS-ORGANIZE: do not move myPtr here. It lives on the surface I am
       pointing at (stage / presenter / tile); yanking it into the host
       box put my own pointer in the wrong place at stale coordinates.
       Reposition it from its stored norm inside its own surface. */
    matePtr.classList.remove("show");
    if (myPtr.parentNode && typeof myPtr._nx === "number"){
      var mr = videoRectIn(myPtr.parentNode, videoForBox(myPtr.parentNode));
      myPtr.style.left = (mr.left + myPtr._nx * mr.width) + "px";
      myPtr.style.top = (mr.top + myPtr._ny * mr.height) + "px";
    }
    Object.keys(remotePointers).forEach(function(k){
      var p = remotePointers[k];
      if (p && p.parentNode !== h.box) h.box.appendChild(p);
    });
    var rr = videoRectIn(h.box, h.video);
    Object.keys(remotePointers).forEach(function(k){
      var p = remotePointers[k];
      if (p && typeof p._nx === "number"){ p.style.left = (rr.left + p._nx * rr.width) + "px"; p.style.top = (rr.top + p._ny * rr.height) + "px"; }
    });
    ghostPtr.classList.remove("show");
    /* Do not hide my/mate pointers here: updateMediaState runs on ordinary
       presence/speaking updates and was erasing live pointers. */
  }
  function sendPointerNorm(nv){
    var now = Date.now();
    if (now - lastPtrSent <= 35) return;
    lastPtrSent = now;
    roomSend({ type: "pointer", x: nv.x, y: nv.y, controlling: controlActive });
  }
  function sendPointerOff(){
    lastPtrSent = 0;
    roomSend({ type: "pointer", off: true, x: -1, y: -1 });
  }
  /* FS-ORGANIZE: ONE pointing rule on every surface, both directions.
     Before: the viewer stage required the pointer tool, but the sharer
     tile/presenter sent a named pointer on any hover with the tool off,
     and myPtr was not moved into the tile/stage parent, so the sharer's
     own pointer was invisible or in the wrong box. */
  function pointOnSurface(box, video, pos){
    if (!pointerOn || !roomCode || !box) return false;
    if (myPtr.parentNode !== box) box.appendChild(myPtr);
    var nv = normToVideo(pos, box, video);
    var r = videoRectIn(box, video);
    myPtr._nx = nv.x; myPtr._ny = nv.y;
    myPtr.style.left = (r.left + nv.x * r.width) + "px";
    myPtr.style.top = (r.top + nv.y * r.height) + "px";
    myPtr.classList.add("show");
    sendPointerNorm(nv);
    return true;
  }
  function pingOnSurface(box, video, pos){
    if (!pointerOn || !roomCode || !box) return;
    var nv = normToVideo(pos, box, video);
    var r = videoRectIn(box, video);
    spawnPingPx(box, r.left + nv.x * r.width, r.top + nv.y * r.height, "");
    roomSend({ type: "ping", x: nv.x, y: nv.y });
  }
  function leaveSurface(){
    if (myPtr.classList.contains("show")) sendPointerOff();
    myPtr.classList.remove("show");
    ghostPtr.classList.remove("show");
  }
  function videoRectIn(box, v){
    /* FS-PTR-ACCURACY: displayed-video rect in the box's UNSCALED px.
       Uses the video ELEMENT's own rect (presenter wrap can differ from
       the video box) divided by the box's zoom scale, then object-fit:
       contain letterboxing inside that element. Formula:
       scale = boxRect.width / box.clientWidth
       el = {left:(vRect.left-boxRect.left)/scale, ...}
       s = min(el.w/videoWidth, el.h/videoHeight); vw=videoWidth*s ...
       left = el.left + (el.w-vw)/2. Sender: nx=(x-left)/width.
       Receiver: x = left + nx*width. Tip lands on the same video point
       at any box size, zoom, theatre/fullscreen, RTL or DPR (CSS px). */
    var w = box.clientWidth || 0, h = box.clientHeight || 0;
    if (!v || !v.videoWidth || !v.videoHeight || !w || !h) return { left: 0, top: 0, width: w, height: h };
    var br = box.getBoundingClientRect(), vr2 = v.getBoundingClientRect();
    var scale = (br.width && w) ? (br.width / w) : 1;
    var el = (vr2.width && vr2.height)
      ? { left: (vr2.left - br.left) / scale, top: (vr2.top - br.top) / scale, width: vr2.width / scale, height: vr2.height / scale }
      : { left: 0, top: 0, width: w, height: h };
    var s = Math.min(el.width / v.videoWidth, el.height / v.videoHeight);
    var vw = v.videoWidth * s, vh = v.videoHeight * s;
    return { left: el.left + (el.width - vw) / 2, top: el.top + (el.height - vh) / 2, width: vw, height: vh };
  }
  function boxPos(e, box){
    var r = box.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, nx: (e.clientX - r.left) / r.width, ny: (e.clientY - r.top) / r.height };
  }
  function normToVideo(pos, box, v){
    var vr = videoRectIn(box, v);
    if (!vr.width || !vr.height) return { x: pos.nx, y: pos.ny };
    var vx = (pos.x - vr.left) / vr.width, vy = (pos.y - vr.top) / vr.height;
    return { x: Math.max(0, Math.min(1, vx)), y: Math.max(0, Math.min(1, vy)) };
  }
  function spawnPingPx(box, px, py, cls){
    var p = document.createElement("div");
    p.className = "ping" + (cls ? " " + cls : "");
    p.style.left = px + "px"; p.style.top = py + "px";
    box.appendChild(p);
    setTimeout(function(){ p.remove(); }, 1600);
  }
  function stagePos(e){
    /* FS-ZOOM-2026-12-02: convert the mouse position from screen px into
       the INNER box's unscaled coordinates: the inner rect already
       accounts for scroll + the zoom transform, so divide by stageZoom.
       The returned nx/ny are fractions of the unscaled inner box, and
       normToVideo() then maps them onto the displayed video rect — so a
       pointer lands on the exact same spot of the colleague's screen at
       50%, 100% or 300% zoom. */
    var r = stageInner.getBoundingClientRect();
    var w = r.width / stageZoom, h = r.height / stageZoom;
    var x = (e.clientX - r.left) / stageZoom, y = (e.clientY - r.top) / stageZoom;
    if (!w || !h) return { x: 0, y: 0, nx: 0, ny: 0 };
    return { x: x, y: y, nx: x / w, ny: y / h };
  }
  function spawnPing(nx, ny, cls){
    var p = document.createElement("div");
    p.className = "ping" + (cls ? " " + cls : "");
    p.style.left = (nx*100) + "%"; p.style.top = (ny*100) + "%";
    stageInner.appendChild(p);
    setTimeout(function(){ p.remove(); }, 1600);
  }
  function showTag(text){
    stageTag.textContent = text; stageTag.classList.add("show");
    clearTimeout(showTag._t);
    showTag._t = setTimeout(function(){ stageTag.classList.remove("show"); }, 2600);
  }

  /* FS-REPAIR: reconnect media in same room/code, no leaving; chat/presence preserved */
  function repairConnection(){
    Object.keys(sigConns).forEach(function(k){ closeSig(k); });
    Object.keys(peers).forEach(function(id){
      if (shareStream) startOutgoing(id, shareStream, "share", true);
      if (camStream) startOutgoing(id, camStream, "cam", true);
      if (micStream && micOn) startOutgoing(id, micStream, "mic", true);
      ["share","cam","mic"].forEach(function(k){ roomSend({ type: "want", kind: k, to: id }); });
    });
    announcePresence();
    showToast("جاري إصلاح الاتصال داخل نفس الاجتماع — بدون مغادرة");
    say("إصلاح الاتصال: أعدنا ربط الشاشة والكاميرا والمايك داخل نفس الغرفة والرمز، والمحادثة والحضور بقيا كما هما.");
  }
  ["repairBtn","repairBtn2"].forEach(function(id){ var b = $(id); if (b) b.addEventListener("click", repairConnection); });
  if ($("audioOnlyBtn")) $("audioOnlyBtn").addEventListener("click", function(){ setAudioOnly(!audioOnlyMode, false); });

  /* ---------- screen share ---------- */
  var shareStarting = false, shareStartWatchdog = null, shareHealthInt = null;
  function resetShareButton(){
    shareStarting = false;
    if (shareStartWatchdog){ clearTimeout(shareStartWatchdog); shareStartWatchdog = null; }
    var lb = $("shareBtnLabel"); if (lb) lb.textContent = shareStream ? fsmT("tb.shareStop", "إيقاف المشاركة") : fsmT("tb.share", "شارك شاشتك");
    var b = $("shareBtn"); if (b) b.classList.toggle("active", !!shareStream);
  }
  function shareTrackDead(){
    if (!shareStream) return false;
    var tracks = shareStream.getVideoTracks();
    return !tracks.length || tracks.every(function(t){ return t.readyState === "ended"; });
  }
  function startShare(){
    if (isCompanion){ say(fsmT("mtg.s_companionView", "النافذة المرافقة للمشاهدة فقط — شارك شاشتك من النافذة الرئيسية للاجتماع.")); return; }
    hideMediaAlert();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia){
      failAlert("share", "مشاركة الشاشة غير متاحة هنا", "افتح رابط الاجتماع في Chrome أو Edge على الكمبيوتر وحاول مرة أخرى.");
      return;
    }
    if (shareStarting) { showToast("طلب المشاركة جارٍ — اختر الشاشة من نافذة المتصفح أو انتظر ثوانٍ ثم حاول مرة أخرى", "waiting"); return; }
    if (shareTrackDead()) stopShare(); /* long session: dead track made the button look dead */
    shareStarting = true;
    say(fsmT("mtg.s_shareReq", "جاري طلب إذن مشاركة الشاشة… اختر الشاشة أو النافذة من نافذة المتصفح التي تظهر الآن."));
    $("shareBtnLabel").textContent = fsmT("tb.shareReq", "جاري الطلب…");
    if (shareStartWatchdog) clearTimeout(shareStartWatchdog);
    shareStartWatchdog = setTimeout(function(){
      if (!shareStarting) return;
      resetShareButton();
      showToast("لم تكتمل مشاركة الشاشة — اضغط «شارك شاشتك» وحاول مرة أخرى", "waiting");
      say("لم تكتمل مشاركة الشاشة. أعدنا الزر إلى حالته — اضغط «شارك شاشتك» وحاول مرة أخرى دون مغادرة الاجتماع.");
    }, 25000);
    var req;
    try { req = navigator.mediaDevices.getDisplayMedia({ video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30, max: 30 } }, audio: false }); }
    catch(err){
      resetShareButton();
      mediaFail("share", "مشاركة الشاشة", err);
      return;
    }
    Promise.resolve(req).then(function(stream){
      shareStarting = false;
      if (shareStartWatchdog){ clearTimeout(shareStartWatchdog); shareStartWatchdog = null; }
      shareStream = stream;
      shareVideo.srcObject = stream;
      var p = shareVideo.play(); if (p && p.catch) p.catch(function(){});
      $("shareBtnLabel").textContent = fsmT("tb.shareStop", "إيقاف المشاركة");
      $("shareBtn").classList.add("active");
      $("hostState").textContent = "يشارك شاشته الآن";
      updateMediaState();
      broadcastLocalStream(stream, "share"); applyMediaProfile();
      announcePresence();
      showTag("أنت مباشر — مشاركة الشاشة تعمل");
      var _pp = $("presenterPanel"); if (_pp) _pp.classList.remove("hidden", "collapsed");
      showToast("افتح النافذة العائمة لترى التأشير فوق عملك — زرها في نافذة المشاركة");
      say("أنت تشارك شاشتك. اضغط «افتح النافذة العائمة لترى التأشير» لتبقى نافذة صغيرة فوق تطبيقاتك فيها مؤشر زملائك ورسمهم وأسماؤهم، أو ابقَ مع النافذة الجانبية داخل الاجتماع.");
      say(fsmT("mtg.s_shareLive", "أنت مباشر الآن — تشارك شاشتك فعليًا، وشاشتك تصل الآن لكل من في الغرفة نفسها من أي جهاز. فعّل «المؤشر المباشر» وحرّك الماوس فوق الشاشة لتشير أمامهم في المكان نفسه."));
      var track = stream.getVideoTracks()[0]; if (track) { try { track.contentHint = "detail"; } catch(e){} }
      if (track) track.addEventListener("ended", function(){
        stopShare();
        showToast("انتهت مشاركة الشاشة — اضغط «شارك شاشتك» للمشاركة من جديد", "waiting");
        say("انتهت مشاركة الشاشة. اضغط «شارك شاشتك» للمشاركة من جديد دون مغادرة الاجتماع.");
      });
      if (track) track.addEventListener("mute", function(){
        setTimeout(function(){
          if (shareStream === stream && track.muted && track.readyState !== "ended")
            showToast("صورة الشاشة متوقفة مؤقتًا — إذا لم تعد، أوقف المشاركة وشارك من جديد", "waiting");
        }, 8000);
      });
      if (shareHealthInt) clearInterval(shareHealthInt);
      shareHealthInt = setInterval(function(){
        if (!shareStream){ clearInterval(shareHealthInt); shareHealthInt = null; return; }
        if (shareTrackDead()){
          stopShare();
          showToast("توقفت مشاركة الشاشة — اضغط «شارك شاشتك» للمشاركة من جديد", "waiting");
        }
      }, 10000);
    }).catch(function(err){
      resetShareButton();
      mediaFail("share", "مشاركة الشاشة", err);
    });
  }
  function stopShare(){
    shareStarting = false;
    if (shareStartWatchdog){ clearTimeout(shareStartWatchdog); shareStartWatchdog = null; }
    if (shareHealthInt){ clearInterval(shareHealthInt); shareHealthInt = null; }
    stopPipLoop(); pipDrawSegments = []; pipPings = []; pipLastPointer = null;
    if (document.pictureInPictureElement) document.exitPictureInPicture().catch(function(){});
    stopBroadcastStream("share");
    if (shareStream){ shareStream.getTracks().forEach(function(t){ t.stop(); }); shareStream = null; }
    shareVideo.srcObject = null;
    $("shareBtnLabel").textContent = fsmT("tb.share", "شارك شاشتك");
    $("shareBtn").classList.remove("active");
    $("hostState").textContent = "متصل من هذا الجهاز";
    Object.keys(remotePointers).forEach(function(k){ hideRemotePointer(k); });
    presenterPtrChip(null);
    updateMediaState();
    Object.keys(remotePeers).forEach(function(id){ var t = remotePeers[id];
      if (t && t.camStream && t.videoEl){ t.videoEl.srcObject = t.camStream; var pp = t.videoEl.play(); if (pp && pp.catch) pp.catch(function(){}); } });
    announcePresence();
  }
  $("shareBtn").addEventListener("click", function(){ if (shareStream && !shareTrackDead()) stopShare(); else startShare(); });
  var _esb=$("emptyShareBtn"); if(_esb)_esb.addEventListener("click", startShare);
  $("shareWaitBtn").addEventListener("click", function(){
    if (shareWaitPeer){
      wantLog["share|" + shareWaitPeer] = { n: 0, at: 0 };
      roomSend({ type: "want", kind: "share", to: shareWaitPeer });
      say(fsmT("mtg.s_shareAsk", "طلبنا إعادة إرسال الشاشة — إذا لم تصل خلال ثوانٍ اضغط «إصلاح الاتصال» بدون مغادرة الاجتماع."));
    }
  });
  /* Copy helpers for the alone-in-room invite card. */
  function copyText(text, okMsg){
    function done(){
      var ok = $("copyOk");
      if (ok){ ok.textContent = okMsg; setTimeout(function(){ ok.textContent = ""; }, 2600); }
    }
    function fallback(){
      var ta = document.createElement("textarea");
      ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy"); } catch(e){}
      ta.remove(); done();
    }
    if (navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(text).then(done).catch(fallback);
    } else fallback();
  }
  var _ccb=$("copyCodeBtn"); if(_ccb)_ccb.addEventListener("click", function(){ copyText(roomCode, fsmT("mtg.copied", "تم نسخ الرمز")); });
  var _ctb = $("copyTopCodeBtn"); if (_ctb) _ctb.addEventListener("click", function(){ copyText(roomCode, fsmT("mtg.copied", "تم نسخ الرمز")); });
  var _ecb = $("emptyCopyBtn"); if (_ecb) _ecb.addEventListener("click", function(){ copyText(roomCode, fsmT("mtg.copied", "تم نسخ الرمز")); });
  var _eclb = $("emptyCopyLinkBtn"); if (_eclb) _eclb.addEventListener("click", function(){
    var qsE = new URLSearchParams(window.location.search || ""); qsE.set("room", roomCode);
    copyText(window.location.origin + window.location.pathname + "?" + qsE.toString(), fsmT("mtg.linkCopied", "تم نسخ رابط الغرفة"));
  });
  /* Copy the current page link with this room in it (?room=…), so the
     colleague opens the exact same room straight from the link. */
  $("copyLinkBtn").addEventListener("click", function(){
    var qsL = new URLSearchParams(window.location.search || "");
    qsL.set("room", roomCode);
    copyText(window.location.origin + window.location.pathname + "?" + qsL.toString(), fsmT("mtg.linkCopied", "تم نسخ رابط الغرفة"));
  });
  /* Core meeting controls stay visible. They must never fade into
     invisibility on touch/mobile and make Share seem to have disappeared. */
  function wakeToolbar(){
    var tb = $("toolbar");
    if (tb) tb.classList.remove("idle");
  }
  var cleanControlsT = null;
  function wakeCleanControls(){
    if (!stageCard) return;
    stageCard.classList.add("controls-visible");
    clearTimeout(cleanControlsT);
    cleanControlsT = setTimeout(function(){ stageCard.classList.remove("controls-visible"); }, 2800);
  }
  document.addEventListener("mousemove", function(){ if (roomCode){ wakeToolbar(); wakeCleanControls(); } });
  document.addEventListener("touchstart", function(){ if (roomCode){ wakeToolbar(); wakeCleanControls(); } }, { passive: true });

  /* ---------- FS-ZOOM-2026-12-02: viewer zoom / fullscreen / theatre ----------
     Zoom scales #stageInner (video + canvas + pointers + labels together)
     with a CSS transform; the stage scrolls past 100% so the viewer can
     pan. Pointer accuracy is preserved because stagePos() divides by
     stageZoom and normToVideo() works in the inner box's unscaled space. */
  function applyZoom(){
    stageZoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, stageZoom));
    stageInner.style.transform = "scale(" + stageZoom + ")";
    stage.classList.toggle("zoomed", stageZoom > 1);
    var zl = $("zoomLabel");
    if (zl) zl.textContent = Math.round(stageZoom * 100) + "%";
  }
  $("zoomInBtn").addEventListener("click", function(){ stageZoom += ZOOM_STEP; applyZoom(); });
  $("zoomOutBtn").addEventListener("click", function(){ stageZoom -= ZOOM_STEP; applyZoom(); });
  $("zoomFitBtn").addEventListener("click", function(){
    stageZoom = 1; applyZoom();
    stage.scrollTop = 0; stage.scrollLeft = 0;
    say(fsmT("mtg.s_zoomFit", "رجعت الشاشة لحجم الملاءمة الكامل (100%)."));
  });
  $("zoomFsBtn").addEventListener("click", function(){
    if (!stageCard) return;
    if (document.fullscreenElement){
      document.exitFullscreen().catch(function(){});
      return;
    }
    try {
      var req = stageCard.requestFullscreen ? stageCard.requestFullscreen() : null;
      if (req && req.catch) req.catch(function(){
        say(fsmT("mtg.s_fsBlocked", "المتصفح منع ملء الشاشة. جرّب من نافذة متصفح كاملة، أو استخدم زر «مسرح» — يكبّر المسرح لملء النافذة دون إذن خاص."));
      });
    } catch(e){
      say(fsmT("mtg.s_fsUnavailable", "ملء الشاشة غير متاح في هذه النافذة. استخدم زر «مسرح» بدلًا منه — يكبّر المسرح لملء النافذة."));
    }
  });
  function setTheatre(on){
    if (!stageCard) return;
    stageCard.classList.toggle("theatre", !!on);
    var tl = $("theatreLabel");
    if (tl) tl.textContent = on ? fsmT("mtg.shrink","تصغير الشاشة") : fsmT("mtg.theatre","مسرح");
    var xl = $("expandStageLabel");
    if (xl) xl.textContent = on ? fsmT("mtg.shrink","تصغير الشاشة") : fsmT("mtg.expand","تكبير الشاشة");
    var xb2 = $("expandStageBtn");
    if (xb2) xb2.setAttribute("aria-label", on ? fsmT("mtg.shrink","تصغير الشاشة") : fsmT("mtg.expand","تكبير الشاشة"));
    if (window.requestAnimationFrame) requestAnimationFrame(function(){ fitCanvas(); layoutPointers(); });
    if (on) say(fsmT("mtg.s_theatreOn", "وضع المسرح: المسرح يملأ النافذة كلها — اضغط «خروج من المسرح» أو انقر نقرة مزدوجة على الشاشة للرجوع."));
  }
  $("zoomTheatreBtn").addEventListener("click", function(){
    setTheatre(!stageCard.classList.contains("theatre"));
  });
  $("expandStageBtn").addEventListener("click", function(){
    setTheatre(!stageCard.classList.contains("theatre"));
  });
  stage.addEventListener("dblclick", function(e){
    if (e.target && e.target.closest && e.target.closest("button")) return;
    setTheatre(!stageCard.classList.contains("theatre"));
  });
  document.addEventListener("fullscreenchange", function(){
    if (window.requestAnimationFrame) requestAnimationFrame(function(){ fitCanvas(); layoutPointers(); });
    if (!document.fullscreenElement) say(fsmT("mtg.s_fsExit", "خرجت من ملء الشاشة."));
  });

  /* ---------- FS-ZOOM-2026-12-02: presenter panel wiring ----------
     PiP uses the share-preview video: on desktop Chrome/Edge it becomes
     a floating OS window, so the shared content stays visible when the
     sharer switches to another app/tab. On failure the user gets a clear
     Arabic message, never silence. */
  /* ---------- FS-POPOUT-2026-12-02: companion pop-out window ----------
     Opens a small separate window on the same room (?popout=1) that goes
     with the sharer across tabs: it shows his own shared screen WITH the
     colleagues' pointers drawn on it, their cameras and names. It joins as
     role='companion' — invisible to the others, no media of its own — so
     it never appears as a fake participant. The user resizes it like any
     window (drag its corner / maximise). */
  function openPopout(){
    if (!roomCode){
      say(fsmT("mtg.s_popoutFirst", "ادخل الغرفة أولًا، وبعدها افتح النافذة المرافقة."));
      return;
    }
    var url = window.location.pathname + "?room=" + encodeURIComponent(roomCode) + "&popout=1";
    var w = null;
    try { w = window.open(url, "tfs-companion-" + roomCode, "width=420,height=640,menubar=no,toolbar=no,location=no,status=no,resizable=yes,scrollbars=no"); } catch(e){ w = null; }
    if (!w || w.closed){
      var msg = "المتصفح منع النافذة المنبثقة — اسمح بالنوافذ المنبثقة لهذا الموقع من أيقونة القفل بجنب شريط العنوان، وبعدها اضغط «نافذة عائمة» مرة ثانية.";
      say(fsmTf("mtg.s_popoutFail", "لم تنفتح النافذة المرافقة. " + msg, { msg: msg }));
      var st = $("presenterStatus"); if (st) st.textContent = msg;
      return;
    }
    try { if (w.focus) w.focus(); } catch(e){}
    say(fsmT("mtg.s_popoutOpen", "فُتحت النافذة المرافقة — ترافقك بين التبويبات: شاشتك ومؤشرات زملائك ظاهرة فيها، وتستطيع تكبيرها وتصغيرها مثل أي نافذة."));
  }
  $("presenterPopoutBtn").addEventListener("click", openPopout);
  $("popoutBtn").addEventListener("click", openPopout);
  $("popoutCloseBtn").addEventListener("click", function(){ try { window.close(); } catch(e){} });
  $("popoutPtrBtn").addEventListener("click", function(){ setPointer(!pointerOn); });
  $("presenterStopBtn").addEventListener("click", function(){ stopShare(); });
  $("presenterCollapseBtn").addEventListener("click", function(){
    var panel = $("presenterPanel");
    panel.classList.toggle("collapsed");
    $("presenterCollapseBtn").textContent = panel.classList.contains("collapsed") ? "+" : "—";
    layoutPointers();
  });

  var _psb=$("presenterSizeBtn");
  if(_psb) _psb.addEventListener("click",function(){
    var panel=$("presenterPanel"), large=panel.classList.toggle("presenter-large");
    panel.style.width=large?"min(500px,calc(100vw - 24px))":"";
    try{ localStorage.setItem("tfs-presenter-large",large?"1":"0"); }catch(e){}
    layoutPointers();
  });
  try{ if(localStorage.getItem("tfs-presenter-large")==="1"){ var _pp0=$("presenterPanel"); _pp0.classList.add("presenter-large"); _pp0.style.width="min(500px,calc(100vw - 24px))"; } }catch(e){}
  var _pr=$("presenterResize");
  if(_pr) _pr.addEventListener("pointerdown",function(ev){
    ev.preventDefault(); ev.stopPropagation();
    var panel=$("presenterPanel"), sx=ev.clientX, sw=panel.getBoundingClientRect().width;
    var rtl=document.documentElement.dir==="rtl";
    function move(e){ var w=Math.max(260,Math.min(560,sw+(rtl?sx-e.clientX:e.clientX-sx))); panel.style.width="min("+Math.round(w)+"px,calc(100vw - 24px))"; }
    function up(){ document.removeEventListener("pointermove",move); document.removeEventListener("pointerup",up); layoutPointers(); }
    document.addEventListener("pointermove",move); document.addEventListener("pointerup",up);
  });
  /* FS-PIP-COMPOSITE: floating window = shared screen + pen drawing +
     named pointers + click pings composited on a canvas, so the sharer
     sees pointing while working in other apps. Raw share PiP alone hid
     every overlay. */
  function drawPipFrame(){
    var cv = $("pipCanvas"); if (!cv || !shareStream) return;
    var g = cv.getContext("2d"); if (!g) return;
    var W = cv.width, H = cv.height;
    g.fillStyle = "#0a101c"; g.fillRect(0, 0, W, H);
    var v = $("presenterShareVideo");
    var vw = v && v.videoWidth, vh = v && v.videoHeight;
    if (!vw || !vh) return;
    /* smooth lens zoom toward click/pen region */
    ptrZoom.scale += (ptrZoom.target - ptrZoom.scale) * 0.18;
    if (ptrZoom.until && Date.now() > ptrZoom.until){ ptrZoom.target = 1; ptrZoom.until = 0; var _l=$("ptrLens"); if(_l) _l.classList.remove("show"); }
    var crop = zoomCrop(ptrZoom.cx, ptrZoom.cy, ptrZoom.scale);
    var sx = crop.x*vw, sy = crop.y*vh, sw = crop.w*vw, sh = crop.h*vh;
    var scale = Math.min(W / sw, H / sh), dw = sw * scale, dh = sh * scale;
    var dx = (W - dw) / 2, dy = (H - dh) / 2;
    try { g.drawImage(v, sx, sy, sw, sh, dx, dy, dw, dh); } catch(e){ return; }
    var mapX = function(nx){ return dx + (nx-crop.x)/crop.w*dw; };
    var mapY = function(ny){ return dy + (ny-crop.y)/crop.h*dh; };
    var now = Date.now();
    pipDrawSegments = pipDrawSegments.filter(function(sg){ return now - sg.at < 120000; });
    g.strokeStyle = "#ff3b30"; g.lineWidth = 5; g.lineCap = "round"; g.lineJoin = "round";
    pipDrawSegments.forEach(function(sg){
      g.beginPath(); g.moveTo(mapX(sg.x1), mapY(sg.y1)); g.lineTo(mapX(sg.x2), mapY(sg.y2)); g.stroke();
    });
    pipPings = pipPings.filter(function(pg){ return now - pg.at < 2600; });
    pipPings.forEach(function(pg){
      var age = (now - pg.at) / 2600, px = mapX(pg.x), py = mapY(pg.y);
      g.strokeStyle = "rgba(96,165,250," + (1 - age) + ")"; g.lineWidth = 5;
      g.beginPath(); g.arc(px, py, 18 + age * 46, 0, Math.PI * 2); g.stroke();
      g.strokeStyle = "rgba(227,200,120," + (1 - age) + ")";
      g.strokeRect(px - 70, py - 44, 140, 88);
    });
    Object.keys(remotePointers).forEach(function(k){
      var el = remotePointers[k];
      if (!el || !el.classList.contains("show") || typeof el._nx !== "number") return;
      var px = mapX(el._nx), py = mapY(el._ny);
      var name = (el.querySelector(".tag") || {}).textContent || "زميلك";
      g.fillStyle = "#60a5fa";
      g.beginPath(); g.moveTo(px, py); g.lineTo(px + 26, py + 34); g.lineTo(px + 10, py + 36); g.lineTo(px + 16, py + 52); g.lineTo(px + 6, py + 56); g.lineTo(px, py + 40); g.closePath(); g.fill();
      g.font = "bold 26px sans-serif";
      var tw = g.measureText(name).width;
      g.fillStyle = "rgba(10,16,28,.92)";
      g.fillRect(Math.min(px + 24, W - tw - 28), Math.max(6, py + 30), tw + 20, 40);
      g.fillStyle = "#fff"; g.textBaseline = "middle";
      g.fillText(name, Math.min(px + 34, W - tw - 18), Math.max(26, py + 50));
    });
    if (ptrZoom.marker){
      var mx = mapX(ptrZoom.marker.x), my = mapY(ptrZoom.marker.y);
      g.strokeStyle = "#ff3b30"; g.lineWidth = 6;
      g.beginPath(); g.arc(mx, my, 34, 0, Math.PI*2); g.stroke();
      g.beginPath(); g.moveTo(mx-48,my); g.lineTo(mx+48,my); g.moveTo(mx,my-48); g.lineTo(mx,my+48); g.stroke();
      g.font = "bold 28px sans-serif"; var mt = ptrZoom.marker.name + " — اضغط هنا";
      var mw = g.measureText(mt).width;
      g.fillStyle = "#ff3b30"; g.fillRect(Math.max(6,Math.min(W-mw-24,mx-mw/2-12)), Math.min(H-56,my+52), mw+24, 46);
      g.fillStyle = "#fff"; g.textBaseline = "middle";
      g.fillText(mt, Math.max(18,Math.min(W-mw-12,mx-mw/2)), Math.min(H-33,my+75));
    }
    if (pipLastPointer && now - pipLastPointer.at < 14000){
      var banner = "👆 " + pipLastPointer.name + " يؤشر هنا";
      g.font = "bold 30px sans-serif";
      var bw = g.measureText(banner).width;
      g.fillStyle = "#e3c878"; g.fillRect((W - bw) / 2 - 16, 12, bw + 32, 48);
      g.fillStyle = "#1a1405"; g.textBaseline = "middle";
      g.fillText(banner, (W - bw) / 2, 37);
    }
  }
  function stopPipLoop(){ if (pipLoopInt){ clearInterval(pipLoopInt); pipLoopInt = null; } }
  function openFloatingPip(){
    var st = $("presenterStatus");
    function pipFail(msg){ if (st) st.textContent = msg; say("النافذة العائمة لم تعمل. " + msg); }
    if (!shareStream){ pipFail("لا توجد مشاركة شاشة الآن — شارك شاشتك أولًا."); return; }
    if (document.pictureInPictureElement){
      document.exitPictureInPicture().catch(function(){});
      if (st) st.textContent = "أُغلقت النافذة العائمة.";
      return;
    }
    var cv = $("pipCanvas"), pv = $("pipVideo");
    if (!cv || !pv || !cv.captureStream || !pv.requestPictureInPicture){
      pipFail("النافذة العائمة غير متاحة هنا. جرّب Chrome أو Edge على الكمبيوتر، أو استخدم النافذة الجانبية داخل الاجتماع.");
      return;
    }
    drawPipFrame();
    if (!pv.srcObject) pv.srcObject = cv.captureStream(15);
    stopPipLoop();
    pipLoopInt = setInterval(drawPipFrame, 66);
    var playP = pv.play(); if (playP && playP.catch) playP.catch(function(){});
    pv.requestPictureInPicture().then(function(){
      if (st) st.textContent = "النافذة العائمة تعمل فوق تطبيقاتك — المؤشر والقلم والاسم يظهرون فيها.";
      say("النافذة العائمة تعمل الآن فوق تطبيقاتك. اعمل بصورة طبيعية، ومؤشر زملائك ورسمهم بالقلم ونقراتهم وأسماؤهم تظهر فيها كبيرة.");
    }).catch(function(){
      stopPipLoop();
      pipFail("تعذر فتح النافذة العائمة. اضغط الزر مرة أخرى، أو استخدم النافذة الجانبية داخل الاجتماع.");
    });
    pv.onleavepictureinpicture = function(){ stopPipLoop(); };
  }
  $("presenterPipBtn").addEventListener("click", openFloatingPip);
  var _pipPrompt = $("pipPromptBtn");
  if (_pipPrompt) _pipPrompt.addEventListener("click", openFloatingPip);
  /* Drag the presenter panel by its header; it stays inside the viewport. */
  (function(){
    var head = $("presenterHead"), panel = $("presenterPanel");
    if (!head || !panel) return;
    var drag = null;
    head.addEventListener("pointerdown", function(e){
      if (e.target && e.target.closest && e.target.closest("button")) return;
      var r = panel.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      head.setPointerCapture(e.pointerId);
    });
    head.addEventListener("pointermove", function(e){
      if (!drag) return;
      var w = panel.offsetWidth, h = panel.offsetHeight;
      var x = Math.max(8, Math.min(window.innerWidth - w - 8, e.clientX - drag.dx));
      var y = Math.max(8, Math.min(window.innerHeight - h - 8, e.clientY - drag.dy));
      panel.style.left = x + "px"; panel.style.top = y + "px";
      panel.style.right = "auto"; panel.style.bottom = "auto";
    });
    head.addEventListener("pointerup", function(){ drag = null; });
    head.addEventListener("pointercancel", function(){ drag = null; });
  })();

  /* ---------- camera ---------- */
  function stopCamera(){
    stopBroadcastStream("cam");
    if (camStream){ camStream.getTracks().forEach(function(t){ t.stop(); }); camStream = null; }
    camVideo.srcObject = null;
    $("camBtnLabel").textContent = fsmT("tb.cam", "الكاميرا"); $("camBtn").classList.remove("active"); $("camBtn").classList.add("off");
    updateMediaState();
    announcePresence();
    say(fsmT("mtg.s_camOff", "انطفأت الكاميرا."));
  }
  function startCamera(){
    if (isCompanion){ say(fsmT("mtg.s_companionCam", "النافذة المرافقة للمشاهدة فقط — شغّل الكاميرا من النافذة الرئيسية للاجتماع.")); return; }
    hideMediaAlert();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){
      failAlert("cam", "الكاميرا غير متاحة في هذه النافذة",
        "ضغطت الزر، لكن المتصفح أو النافذة المدمجة اللي فاتحة الصفحة ما توفر الوصول للكاميرا أصلًا — ولهذا ما ظهر أي طلب إذن. افتح رابط الأداة بمتصفح Chrome أو Edge بنافذة كاملة، واسمح بالكاميرا من أيقونة القفل بجنب شريط العنوان، وبعدها اضغط الزر مرة ثانية.");
      return;
    }
    say(fsmT("mtg.s_camReq", "جاري طلب إذن الكاميرا… إذا ظهرت نافذة سماح اضغط «سماح / Allow»."));
    $("camBtnLabel").textContent = fsmT("tb.camReq", "جاري الطلب…");
    var req;
    var _camId = ""; try { _camId = (JSON.parse(localStorage.getItem("tfs-settings") || "{}").camId) || ""; } catch(e){}
    var _pr = mediaProfile(participantTotal(), mediaDegrade, audioOnlyMode);
    var _camCons = { width:{ideal:_pr.camW,max:_pr.camW}, height:{ideal:_pr.camH,max:_pr.camH}, frameRate:{ideal:_pr.camFps,max:_pr.camFps} };
    if (_camId) _camCons.deviceId = { exact: _camId };
    try { req = navigator.mediaDevices.getUserMedia({ video: _camCons, audio: false }); }
    catch(err){
      $("camBtnLabel").textContent = fsmT("tb.cam", "الكاميرا");
      mediaFail("cam", "الكاميرا", err);
      return;
    }
    Promise.resolve(req).then(function(stream){
      camStream = stream; camVideo.srcObject = stream;
      var p = camVideo.play(); if (p && p.catch) p.catch(function(){});
      $("camBtnLabel").textContent = fsmT("tb.camStop", "إيقاف الكاميرا"); $("camBtn").classList.add("active"); $("camBtn").classList.remove("off");
      updateMediaState();
      broadcastLocalStream(stream, "cam"); applyMediaProfile();
      announcePresence();
      showTag("أنت مباشر — الكاميرا تعمل");
      say(fsmT("mtg.s_camLive", "أنت مباشر الآن — الكاميرا تعمل، وصورتك تصل الآن لكل من في الغرفة نفسها من أي جهاز، وتظهر صورتك هنا على جهازك في الوقت نفسه."));
      var track = stream.getVideoTracks()[0];
      if (track) track.addEventListener("ended", stopCamera);
    }).catch(function(err){
      $("camBtnLabel").textContent = fsmT("tb.cam", "الكاميرا");
      mediaFail("cam", "الكاميرا", err);
    });
  }
  $("camBtn").addEventListener("click", function(){ camStream ? stopCamera() : startCamera(); });
  var _ecam=$("emptyCamBtn"); if(_ecam)_ecam.addEventListener("click", function(){ camStream ? stopCamera() : startCamera(); });

  /* ---------- mic ---------- */
    function stopMic(){
    stopBroadcastStream("mic");
    if (micStream){ micStream.getTracks().forEach(function(t){ t.stop(); }); micStream = null; }
    micOn = false; micMuted = false; hostMuted = false;
    stopLocalLevel();
    updateMicButton();
    sendMicState();
    say(fsmT("mtg.s_micOff", "المايك مغلق."));
  }
  function applyMicTrackState(){
    if (micStream) micStream.getAudioTracks().forEach(function(t){ t.enabled = !(micMuted || hostMuted); });
  }
  function updateMicButton(){
    var on = micOn, muted = micMuted || hostMuted;
    $("micBtnLabel").textContent = !on ? fsmT("tb.mic", "المايك") : (muted ? fsmT("tb.micUnmute", "فك الكتم") : fsmT("tb.micMute", "كتم المايك"));
    $("micBtn").classList.toggle("active", on && !muted);
    $("micBtn").classList.toggle("off", !on || muted);
    $("micBtn").classList.toggle("is-muted", !!muted);
    $("micBtn").setAttribute("aria-pressed", String(on && !muted));
  }
  function sendMicState(){
    if (!roomCode) return;
    roomSend({ type: "mic-state", mic: micOn && !micMuted && !hostMuted, muted: micMuted || hostMuted });
    announcePresence();
  }
  function toggleMicMute(){
    if (!micStream){ startMic(false, false); return; }
    if (hostMuted){ say(fsmT("mtg.s_hostMutedMe2", "المضيف كتم مايكك — اضغط «فك الكتم» وسنخبر المضيف أنك فككت الكتم.")); hostMuted = false; }
    micMuted = !micMuted;
    applyMicTrackState();
    updateMicButton();
    sendMicState();
    say(micMuted ? fsmT("mtg.s_micMuted", "مايكك مكتوم — الفريق لا يسمعك. اضغط «فك الكتم» حتى يسمعوك.") : fsmT("mtg.s_micOpen", "المايك مفتوح — صوتك يصل إلى الفريق."));
  }
  function applyHostMute(muted){
    hostMuted = !!muted;
    if (hostMuted) micMuted = true;
    applyMicTrackState();
    updateMicButton();
    sendMicState();
    if (hostMuted){ showToast(fsmT("mtg.t_hostMutedMe", "المضيف كتم مايكك"), "waiting"); say(fsmT("mtg.s_hostMutedMe", "المضيف كتم مايكك. اضغط «فك الكتم» إذا أردت التكلم.")); }
  }
  /* Mic level: AnalyserNode on my own mic. The bar shows I am live; if I
     speak while muted, the "you are muted" warning appears. */
  function startLocalLevel(){
    stopLocalLevel();
    if (!micStream || !window.AudioContext) return;
    try {
      var c = ac(); if (!c) return;
      if (localAnalyser && localAnalyser._src) { try { localAnalyser._src.disconnect(); } catch(e){} }
      var src = c.createMediaStreamSource(micStream);
      localAnalyser = c.createAnalyser(); localAnalyser._src = src;
      localAnalyser.fftSize = 512;
      src.connect(localAnalyser);
      var data = new Uint8Array(localAnalyser.frequencyBinCount);
      localLevelInt = setInterval(function(){
        if (!localAnalyser) return;
        localAnalyser.getByteTimeDomainData(data);
        var sum = 0;
        for (var i = 0; i < data.length; i++){ var v = (data[i] - 128) / 128; sum += v * v; }
        var level = Math.min(1, Math.sqrt(sum / data.length) * 4);
        var fill = $("micLevelFill");
        if (fill) fill.style.width = Math.round(level * 100) + "%";
        var _mc=$("tileMyCam"); if(_mc) _mc.classList.toggle("speaking", level>0.08 && !(micMuted||hostMuted));
        var mutedNow = micMuted || hostMuted;
        var warn = $("micWarn");
        if (warn) warn.classList.toggle("hidden", !(mutedNow && level > 0.22));
        if (mutedNow && level > 0.22 && Date.now() - lastMutedWarnAt > 8000){
          lastMutedWarnAt = Date.now();
          showToast(fsmT("mtg.t_micWarn", "المايك مغلق وأنت تتكلم — اضغط «فك الكتم»"), "waiting");
        }
      }, 200);
    } catch (e) { localAnalyser = null; }
  }
  function stopLocalLevel(){
    if (localLevelInt){ clearInterval(localLevelInt); localLevelInt = null; }
    localAnalyser = null;
    var fill = $("micLevelFill"); if (fill) fill.style.width = "0%";
    var _mc2=$("tileMyCam"); if(_mc2) _mc2.classList.remove("speaking");
    var warn = $("micWarn"); if (warn) warn.classList.add("hidden");
  }
  /* Speaking indicator for colleagues: one AnalyserNode per remote mic. */
  function startPeerLevel(sid, stream){
    if (!window.AudioContext) return;
    try {
      var c = ac(); if (!c) return;
      if (peerAnalysers[sid] && peerAnalysers[sid].src) { try { peerAnalysers[sid].src.disconnect(); } catch(e){} }
      var src = c.createMediaStreamSource(stream);
      var an = c.createAnalyser(); an.fftSize = 256;
      src.connect(an);
      peerAnalysers[sid] = { an: an, src: src, data: new Uint8Array(an.frequencyBinCount) };
    } catch (e) {}
  }
  setInterval(function(){
    var changed = false;
    Object.keys(peerAnalysers).forEach(function(sid){
      var rec = peerAnalysers[sid]; if (!rec) return;
      rec.an.getByteTimeDomainData(rec.data);
      var sum = 0;
      for (var i = 0; i < rec.data.length; i++){ var v = (rec.data[i] - 128) / 128; sum += v * v; }
      var level = Math.sqrt(sum / rec.data.length);
      var t = remotePeers[sid];
      if (t){
        var speaking = level > 0.04 && !!(peers[sid] && peers[sid].mic);
        if (t.el.classList.contains("speaking") !== speaking){ t.el.classList.toggle("speaking", speaking); changed = true; }
      }
    });
    /* Speaking class only: do not rebuild presenter chips or hide pointers. */
  }, 300);
    /* FS-BATCH1: mute on entry. startMic(mutedOnStart=true) is used when
     joining: the mic starts MUTED (permission asked on the join gesture)
     and the user unmutes explicitly. Pressing the mic button starts it
     unmuted (explicit action). Muting is real (track.enabled=false) — the
     stream stays alive, so unmuting is instant. silent=true suppresses
     the blocking error dialog (used for the automatic entry attempt). */
  function startMic(mutedOnStart, silent){
    if (isCompanion){ say(fsmT("mtg.s_companionMic", "النافذة المرافقة للمشاهدة فقط — شغّل المايك من النافذة الرئيسية للاجتماع.")); return; }
    hideMediaAlert();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){
      if (!silent) failAlert("mic", "المايك غير متاح في هذه النافذة",
        "ضغطت الزر، لكن المتصفح أو النافذة المدمجة اللي فاتحة الصفحة ما توفر الوصول للمايك أصلًا — ولهذا ما ظهر أي طلب إذن. افتح رابط الأداة بمتصفح Chrome أو Edge بنافذة كاملة واسمح بالمايك من أيقونة القفل، وبعدها حاول مرة ثانية.");
      return;
    }
    say(fsmT("mtg.s_micReq", "جاري طلب إذن المايك… إذا ظهرت نافذة سماح اضغط «سماح / Allow»."));
    var req;
    var _micId = ""; try { _micId = (JSON.parse(localStorage.getItem("tfs-settings") || "{}").micId) || ""; } catch(e){}
    var _audioCons = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 };
    if (_micId) _audioCons.deviceId = { exact: _micId };
    try { req = navigator.mediaDevices.getUserMedia({ audio: _audioCons }); }
    catch(err){ if (!silent) mediaFail("mic", "المايك", err); return; }
    Promise.resolve(req).then(function(stream){
      micStream = stream; micOn = true;
      micMuted = !!mutedOnStart; hostMuted = false;
      applyMicTrackState();
      startLocalLevel();
      updateMicButton();
      broadcastLocalStream(stream, "mic");
      sendMicState();
      say(micMuted
        ? fsmT("mtg.s_micLiveMuted", "المايك يعمل لكنه مكتوم افتراضيًا. اضغط «فك الكتم» حتى يسمعك الفريق — وشريط مستوى المايك أدناه يبين لك أن مايكك حي.")
        : fsmT("mtg.s_micLive", "المايك يعمل. صوتك يصل الآن لكل من في الغرفة نفسها من أي جهاز عبر اتصال الغرفة نفسه."));
    }).catch(function(err){
      if (!silent) mediaFail("mic", "المايك", err);
      else say(fsmT("mtg.s_micOffHint", "المايك مغلق — اضغط زر «المايك» لتشغيله متى أردت."));
    });
  }
  $("micBtn").addEventListener("click", function(){ micOn ? toggleMicMute() : startMic(false, false); });

  /* ---------- live pointer ---------- */
  function setPointer(on){
    pointerOn = on;
    $("ptrBtn").classList.toggle("active-gold", on);
    $("ptrBtn").setAttribute("aria-pressed", on ? "true" : "false");
    stage.classList.toggle("hide-cursor", on);
    if (coordChip) coordChip.classList.toggle("show", on);
    if (!on){ myPtr.classList.remove("show"); if (roomCode) sendPointerOff(); }
    say(on ? fsmTf("mtg.s_ptrOn", "المؤشر المباشر مفعّل. مؤشرك يظهر باسم «" + esc(user.name || "أنت") + "» — حرّك فوق الشاشة واضغط أي مكان حتى تُظهر وميض تنبيه عند الطرف الآخر.", { name: esc(user.name || "أنت") })
           : fsmT("mtg.s_ptrOff", "المؤشر المباشر مغلق."));
  }
  $("ptrBtn").addEventListener("click", function(){ setPointer(!pointerOn); });

  stage.addEventListener("pointermove", function(e){
    var pos = stagePos(e);
    /* Sharer alone points on presenter/tile, not the big stage. */
    if (!(shareStream && !remoteShareStream)){
      if (pointOnSurface(stageInner, remoteShareStream ? $("remoteVideo") : null, pos) && coordChip)
        coordChip.textContent = "x: " + myPtr._nx.toFixed(3) + " · y: " + myPtr._ny.toFixed(3);
    }
    if (drawing && drawOn){
      ctx.strokeStyle = "#ff3b30"; ctx.lineWidth = 3.5; ctx.lineCap = "round"; ctx.lineJoin = "round";
      ctx.beginPath(); ctx.moveTo(lastX, lastY); ctx.lineTo(pos.x, pos.y); ctx.stroke();
      /* REAL in this build: the segment also goes to every peer over the
         room channel (video-fraction coords, like the pointer), throttled. */
      var nowD = Date.now();
      if (nowD - lastDrawSent > 45){
        lastDrawSent = nowD;
        roomSend({ type: "draw",
          from2: normToVideo({ x: lastX, y: lastY }, stageInner, pointerHost().video),
          to: normToVideo(pos, stageInner, pointerHost().video),
          mid: clientId + "-draw-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7) });
      }
      lastX = pos.x; lastY = pos.y;
    }
  });
  stage.addEventListener("pointerleave", function(){
    leaveSurface();
    drawing = false;
  });
  stage.addEventListener("pointerdown", function(e){
    var pos = stagePos(e);
    if (drawOn){
      drawing = true; lastX = pos.x; lastY = pos.y;
      ctx.fillStyle = "#ff3b30"; ctx.beginPath(); ctx.arc(pos.x, pos.y, 1.8, 0, 7); ctx.fill();
    } else if (roomCode && remoteShareStream){
      if (!pointerOn) setPointer(true);
      pingOnSurface(stageInner, $("remoteVideo"), pos);
      pointOnSurface(stageInner, $("remoteVideo"), pos);
      showTag("أشرت هنا — زميلك يشوف الوميض بنفس المكان");
    }
    if (controlGranted) spawnPing(pos.nx, pos.ny, "red");
  });
  window.addEventListener("pointerup", function(){ drawing = false; });

  /* Pointing on my own share preview tile: I am the sharer, so this tile IS
     the shared screen — my pointer and pings go out from here and land on
     the same spot on the colleague's big stage, and theirs land here. */
  var myShareTile = $("tileMyShare");
  myShareTile.addEventListener("pointermove", function(e){
    if (!shareStream) return;
    pointOnSurface(myShareTile, shareVideo, boxPos(e, myShareTile));
  });
  myShareTile.addEventListener("pointerleave", leaveSurface);
  myShareTile.addEventListener("pointerdown", function(e){
    if (!shareStream) return;
    pingOnSurface(myShareTile, shareVideo, boxPos(e, myShareTile));
  });

  /* Sharer pointing on the presenter side window: this was missing, so a
     sharer moving over their own side preview sent no pointer at all. */
  var presenterWrap = $("presenterShareWrap");
  if (presenterWrap){
    presenterWrap.addEventListener("pointermove", function(e){
      if (!shareStream) return;
      pointOnSurface(presenterWrap, $("presenterShareVideo"), boxPos(e, presenterWrap));
    });
    presenterWrap.addEventListener("pointerleave", leaveSurface);
    presenterWrap.addEventListener("pointerdown", function(e){
      if (!shareStream) return;
      pingOnSurface(presenterWrap, $("presenterShareVideo"), boxPos(e, presenterWrap));
    });
  }

  /* ---------- drawing ---------- */
  $("drawBtn").addEventListener("click", function(){
    drawOn = !drawOn;
    canvas.classList.toggle("on", drawOn);
    $("drawBtn").classList.toggle("active-gold", drawOn);
    $("drawBtn").setAttribute("aria-pressed", drawOn ? "true" : "false");
    if (drawOn && pointerOn) setPointer(false);
    say(drawOn ? fsmT("mtg.s_drawOn", "وضع الرسم مفعّل. اسحب فوق الشاشة حتى ترسم خطوطًا توضيحية.") : fsmT("mtg.s_drawOff", "وضع الرسم مغلق."));
  });
  $("clearBtn").addEventListener("click", function(){
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    clearPresenterDraw();
    roomSend({ type: "draw-clear", mid: clientId + "-clear-" + Date.now() });
    say(fsmT("mtg.s_drawCleared", "تم مسح الرسم من الشاشة — لديك ولدى زملائك."));
  });

  /* FS-UI3-STEP4: the teammate-pointer simulation demo (simBtn /
     emptySimBtn) was removed from the user-facing UI; simulateMate()
     went with it. A real colleague's pointer arrives over the room
     channel and shows with their name and colour. */

  /* ---------- remote control (REAL, in-browser, over the room channel) ----------
     The requester asks one colleague; the colleague approves/denies in the
     dialog; while approved, the requester's pointer arrives with the
     "controlling" flag and shows on the other side tagged "يتحكم", and
     their pings flash there. Either side can stop instantly. This moves a
     pointer inside the browser only — moving the other computer's OS mouse
     still needs a desktop app (Phase 2) and is never claimed here. */
  function firstPeerId(){
    var ids = Object.keys(peers);
    for (var i = 0; i < ids.length; i++){ if (peers[ids[i]] && peers[ids[i]].viaWs) return ids[i]; }
    return ids[0] || "";
  }
  $("ctrlBtn").addEventListener("click", function(){
    if (controlActive){ say(fsmT("mtg.s_ctrlAlready", "أنت تتحكم أصلًا — مؤشرك يظهر عند زميلك بعلامة «يتحكم». أوقفه من زر «إيقاف التحكم فورًا».")); return; }
    var target = firstPeerId();
    if (!target){ say(fsmT("mtg.s_ctrlNoPeer", "لا يوجد مشارك آخر في الغرفة بعد — ادعُ زميلك بنفس الرمز أولًا.")); return; }
    controlTarget = target;
    roomSend({ type: "control-request", to: target });
    say(fsmTf("mtg.s_ctrlSent", "أرسلت طلب تحكم إلى " + esc((peers[target] && peers[target].name) || "زميلك") + " — بانتظار موافقته من نافذة التأكيد لديه.", { name: esc((peers[target] && peers[target].name) || "زميلك") }));
  });
  $("denyBtn").addEventListener("click", function(){
    $("dialogBack").classList.remove("show");
    if (controlRequestFrom) roomSend({ type: "control-response", approved: false, to: controlRequestFrom });
    controlRequestFrom = "";
    say(fsmT("mtg.s_ctrlDenied", "انرفض طلب التحكم. المؤشر المباشر والرسم يعملان دون أي صلاحية تحكم — آمن وكافٍ لأغلب العمل."));
  });
  $("grantBtn").addEventListener("click", function(){
    $("dialogBack").classList.remove("show");
    var grantedTo = controlRequestFrom;
    controlRequestFrom = "";
    controlGranted = true; controlGrantedTo = grantedTo;
    if (grantedTo) roomSend({ type: "control-response", approved: true, to: grantedTo });
    var ps = $("permState");
    ps.classList.add("granted");
    ps.textContent = fsmT("perm.activeDesc", "يمكنك إيقاف التحكم فورًا في أي لحظة من الزر الأحمر أدناه.");
    syncControlUI();
    renderPeers();
    showTag("تم منح التحكم — مؤشر زميلك مسيطر الآن");
    say(fsmT("mtg.s_ctrlGrantedPeer", "انمنح التحكم. زميلك يستطيع أن يأشّر وينقّر داخل المتصفح فقط — ماوس نظام التشغيل لا يتحرك، وهذا يحتاج تطبيق سطح مكتب (مرحلة ثانية)."));
  });
  syncControlUI();
  $("revokeBtn").addEventListener("click", function(){
    if (controlGrantedTo) roomSend({ type: "control-stop", to: controlGrantedTo });
    if (controlTarget) roomSend({ type: "control-stop", to: controlTarget });
    controlGranted = false; controlGrantedTo = "";
    controlActive = false; controlTarget = "";
    ghostPtr.classList.remove("show");
    syncControlUI();
    renderPeers();
    say(fsmT("mtg.s_ctrlStopped", "توقف التحكم فورًا وعادت السيطرة الكاملة إليك."));
  });

  /* ---------- end / leave ---------- */
  function stopAllMedia(){
    stopShare();
    if (camStream){ camStream.getTracks().forEach(function(t){ t.stop(); }); camStream = null; camVideo.srcObject = null; $("camBtnLabel").textContent = fsmT("tb.cam", "الكاميرا"); $("camBtn").classList.remove("active"); $("camBtn").classList.add("off"); }
    if (micStream){ micStream.getTracks().forEach(function(t){ t.stop(); }); micStream = null; }
    micOn = false; $("micBtnLabel").textContent = fsmT("tb.mic", "المايك"); $("micBtn").classList.remove("active"); $("micBtn").classList.add("off");
    handRaised = false;
    var _hb = $("handBtn"); if (_hb){ _hb.classList.remove("active-gold"); _hb.setAttribute("aria-pressed", "false"); var _hl = $("handBtnLabel"); if (_hl) _hl.textContent = fsmT("tb.hand", "رفع اليد"); }
    if (pointerOn) setPointer(false);
    if (drawOn){ drawOn = false; canvas.classList.remove("on"); $("drawBtn").classList.remove("active-gold"); }
    if (controlGranted || controlActive) $("revokeBtn").click();
    /* FS-BATCH2: guard the canvas context — if getContext("2d") ever returns
       null (headless/jsdom, unusual WebView), leaving the room must still
       work; an unguarded clearRect here used to throw and trap the user in
       the room view before the lobby lines below ran. */
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    hideMediaAlert();
    updateMediaState();
  }
  $("endBtn").addEventListener("click", confirmLeave);

  /* FS-UI3-STEP6: More sheet (mobile overflow). The sheet actions are
     built from the real toolbar buttons (icon + label cloned), so the sheet
     always matches the toolbar; tapping one clicks the real button. */
  var MORE_BTNS = ["drawBtn", "clearBtn", "mirrorBtn", "reactBtn", "filesBtn", "hostBtn", "ctrlBtn", "repairBtn", "audioOnlyBtn", "managerBtn", "popoutBtn"];
  function buildMoreSheet(){
    var grid = $("moreGrid"); if (!grid) return;
    grid.innerHTML = "";
    MORE_BTNS.forEach(function(id){
      var src = $(id); if (!src) return;
      var b = document.createElement("button");
      b.type = "button"; b.className = "more-action"; b.id = "more-" + id;
      var ic = src.querySelector(".ic");
      if (ic){
        var icc = ic.cloneNode(true);
        /* The chat icon carries its unread dot + id — strip both from the
           clone (no duplicate ids; the sheet action needs no own dot). */
        var _dot = icc.querySelector(".tbtn-dot"); if (_dot) _dot.remove();
        icc.querySelectorAll("[id]").forEach(function(n){ n.removeAttribute("id"); });
        b.appendChild(icc);
      }
      /* The label is the button's LAST element child (span:last-child would
         match the chat unread dot inside .ic instead). */
      var lb = src.lastElementChild;
      if (lb && lb.tagName === "SPAN") b.appendChild(lb.cloneNode(true));
      b.addEventListener("click", function(){
        closeMoreSheet();
        try { src.click(); } catch (e) {}
      });
      grid.appendChild(b);
    });
  }
  function openMoreSheet(){
    buildMoreSheet(); /* fresh labels/active states every open */
    var s = $("moreSheet"); if (s) s.classList.add("open");
    var bd = $("moreBackdrop"); if (bd) bd.classList.add("open");
    var mb = $("moreBtn"); if (mb) mb.setAttribute("aria-expanded", "true");
    anchorMenu(s, mb, "above");
  }
  function closeMoreSheet(){
    var s = $("moreSheet"); if (s) s.classList.remove("open");
    var bd = $("moreBackdrop"); if (bd) bd.classList.remove("open");
    var mb = $("moreBtn"); if (mb) mb.setAttribute("aria-expanded", "false");
  }
  document.addEventListener("keydown", function(ev){
    if (ev.key === "Escape"){ closeMoreSheet(); closeSide(); }
  });
  window.addEventListener("resize", function(){
    var s = $("moreSheet");
    if (s && s.classList.contains("open")) anchorMenu(s, $("moreBtn"), "above");
    var pop = $("roomInfoPop");
    if (pop && !pop.classList.contains("hidden")) anchorMenu(pop, $("roomInfoBtn"), "below");
  });
  buildMoreSheet();
  /* Self-view mirror: ONLY my own preview/seat photo mirror (natural
     mirror); remote tiles/seats are never transformed, so colleagues
     see text/gestures correct. Default on, remembered. */
  (function initMirror(){
    var on = true;
    try { on = localStorage.getItem("tfs-mirror-self") !== "0"; } catch(e){}
    function apply(){ document.body.classList.toggle("mirror-self", on); var b=$("mirrorBtn"); if(b)b.setAttribute("aria-pressed", on?"true":"false"); }
    apply();
    var mb = $("mirrorBtn");
    if (mb) mb.addEventListener("click", function(){ on = !on; try{ localStorage.setItem("tfs-mirror-self", on?"1":"0"); }catch(e){} apply(); say(on ? fsmT("mtg.s_mirrorOn","مرآة صورتك مفعّلة — ترى نفسك كالمرآة، وزملاؤك يرونك بصورة صحيحة غير معكوسة.") : fsmT("mtg.s_mirrorOff","مرآة صورتك مغلقة — ترى نفسك كما يراك زملاؤك بالضبط.")); });
  })();
  if ($("moreBtn")) $("moreBtn").addEventListener("click", openMoreSheet);
  if ($("moreCloseBtn")) $("moreCloseBtn").addEventListener("click", closeMoreSheet);
  if ($("moreBackdrop")) $("moreBackdrop").addEventListener("click", closeMoreSheet);
  if ($("sideBackdrop")) $("sideBackdrop").addEventListener("click", closeSide);

  /* ---------- FS-UI3-STEP4: side panel tabs + toolbar panel buttons ---------- */
  ["people", "chat", "files", "host"].forEach(function(n){
    var tb = $("sideTab-" + n);
    if (tb) tb.addEventListener("click", function(){ openSideTab(n); });
  });
  var _scb = $("sideCloseBtn"); if (_scb) _scb.addEventListener("click", closeSide);
  var _pplB = $("peopleBtn"); if (_pplB) _pplB.addEventListener("click", function(){ openSideTab("people"); });
  var _chB = $("chatBtn"); if (_chB) _chB.addEventListener("click", function(){ openSideTab("chat"); });
  var _flB = $("filesBtn"); if (_flB) _flB.addEventListener("click", function(){ openSideTab("files"); });
  var _hoB = $("hostBtn"); if (_hoB) _hoB.addEventListener("click", function(){ openSideTab("host"); });
  var _rxB = $("reactBtn"); if (_rxB) _rxB.addEventListener("click", function(){ openSideTab("chat"); });

  /* ---------- FS-BATCH1 wiring: hand, reactions, bell, host controls ---------- */
  $("handBtn").addEventListener("click", function(){
    handRaised = !handRaised;
    $("handBtn").classList.toggle("active-gold", handRaised);
    $("handBtn").setAttribute("aria-pressed", handRaised ? "true" : "false");
    $("handBtnLabel").textContent = handRaised ? fsmT("tb.handDown", "إنزال اليد") : fsmT("tb.hand", "رفع اليد");
    roomSend({ type: "hand", raised: handRaised, at: Date.now() });
    announcePresence();
    say(handRaised ? fsmT("mtg.s_handUp", "رفعت يدك — المضيف والفريق يرونها أول القائمة.") : fsmT("mtg.s_handDown", "نزلت يدك."));
  });
  document.querySelectorAll(".react-btn").forEach(function(btn){
    btn.addEventListener("click", function(){
      var emoji = btn.dataset.emoji || "👍";
      floatReaction(clientId, emoji);
      roomSend({ type: "reaction", emoji: emoji });
    });
  });
  (function initBellBtn(){
    var b = $("bellBtn"); if (!b) return;
    function paint(){
      /* FS-BATCH2: the bell icon is an inline SVG in the HTML now; only
         the text label changes (textContent here used to wipe the SVG). */
      var l = $("bellBtnLabel");
      if (l) l.textContent = soundsEnabled ? fsmT("top.bellOn", "الأصوات") : fsmT("top.bellOff", "الأصوات مكتومة");
      b.setAttribute("title", fsmT("top.bellTitle", "صوت الجرس عند دخول/خروج شخص"));
      b.classList.toggle("muted", !soundsEnabled);
      b.setAttribute("aria-pressed", soundsEnabled ? "true" : "false");
    }
    paint();
    b.addEventListener("click", function(){
      soundsEnabled = !soundsEnabled;
      try { localStorage.setItem("tfs-sounds", soundsEnabled ? "on" : "off"); } catch (e) {}
      paint();
      say(soundsEnabled ? fsmT("mtg.s_bellOn", "أصوات التنبيهات (الجرس) تعمل — تسمع دخول وخروج الزملاء.") : fsmT("mtg.s_bellOff", "أصوات التنبيهات مكتومة — لا تسمع جرس الدخول والخروج."));
    });
  })();
  $("muteAllBtn").addEventListener("click", function(){
    sendHostCmd("mute-all");
    showToast(fsmT("mtg.t_muteAllSent", "أرسلت أمر كتم الكل"));
  });
  $("endAllBtn").addEventListener("click", function(){
    if (!confirm(fsmT("mtg.confirmEndAll", "إنهاء الاجتماع للجميع؟ يخرج كل المشاركين وتنتهي الغرفة."))) return;
    sendHostCmd("end-all");
  });
  $("peersList").addEventListener("click", function(ev){
    var t = ev.target && ev.target.closest ? ev.target.closest("[data-act]") : null;
    if (!t) return;
    var id = t.dataset.id, act = t.dataset.act;
    if (act === "mute") sendHostCmd("mute-one", id);
    if (act === "kick"){
      var nm = (peers[id] && peers[id].name) || "هذا المشارك";
      if (!confirm(fsmTf("mtg.confirmKick", "إخراج " + nm + " من الغرفة؟", { name: nm }))) return;
      sendHostCmd("kick", id);
    }
  });
  $("waitingList").addEventListener("click", function(ev){
    var t = ev.target && ev.target.closest ? ev.target.closest("[data-wact]") : null;
    if (!t) return;
    var id = t.dataset.wid, act = t.dataset.wact;
    if (act === "admit"){ wsSend({ type: "host-cmd", cmd: "admit", to: id }); }
    if (act === "decline"){
      wsSend({ type: "host-cmd", cmd: "decline", to: id });
      removeWaitingItem(id);
    }
  });

  /* ---------- chat ---------- */
  $("chatForm").addEventListener("submit", function(ev){
    ev.preventDefault();
    var v = $("chatInput").value.trim();
    if (!v) return;
    addChatMsg(user.name || "أنت", v, true);
    var mid = clientId + "-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7);
    seenChat[mid] = 1;
    roomSend({ type: "chat", text: v, mid: mid });
    $("chatInput").value = "";
  });

  document.addEventListener("keydown", function(e){
    if (e.key === "Escape"){
      $("dialogBack").classList.remove("show");
      if (pointerOn) setPointer(false);
    }
  });

  /* ---------- FS-BATCH2: Workspace bridge ----------
     app.js is a closed IIFE, so the Workspace module (public/workspace.js,
     loaded after app.js) talks to the meeting through this small bridge.
     It exposes ONLY what the Workspace needs: identity, room/project
     state, room messaging, toasts, and starting a meeting from a project.
     The bell, host, waiting-room and media code are NOT exposed here.
     TODO Batch 2 Phase 2: members/permissions + Owner/Admin panel plug
     into the roles seam (server isHost/handleHostCmd + brand.js), not here. */
  function fsmHook(name, d){
    try { var h = window.__fsmHooks && window.__fsmHooks[name]; if (typeof h === "function") h(d || {}); } catch (e) {}
  }
  function startProjectMeeting(projectId){
    /* Called by the Workspace "ابدأ اجتماع" button. Reuses the exact
       create-room flow: a fresh 8-char code, same host/waiting/bell rules.
       If we already know the user's name+email (saved identity), enter
       straight away; otherwise prefill the code, show the lobby entry
       card and let the normal join form finish the job (the pending
       project id is kept in activeProjectId and picked up by enterRoom). */
    unlockAudio();
    activeProjectId = projectId || "";
    var code = genCode();
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem("tfs-identity") || "null"); } catch (e) {}
    if (saved && saved.name && saved.email){
      enterRoom(saved.name, saved.email, code, { projectId: projectId, returnTo: "project", returnProjectId: projectId });
      return;
    }
    showLanding();
    var inCode = $("inCode");
    if (inCode) inCode.value = code;
    var ec = document.querySelector(".entry-card");
    if (ec) ec.scrollIntoView({ behavior: "smooth", block: "center" });
    var nm = $("inName"); if (nm) nm.focus();
    showToast(fsmT("mtg.t_projectJoin", "اكتب اسمك وبريدك الإلكتروني ثم اضغط «ادخل الاجتماع» — الاجتماع مربوط بالمشروع المختار."));
    say(fsmTf("mtg.s_projectMeeting", "بدء اجتماع من مشروع: رمز الغرفة الجديدة " + esc(code) + " جاهز — أكمل اسمك وبريدك الإلكتروني واضغط «ادخل الاجتماع».", { code: esc(code) }));
  }
  window.FSM = {
    setScreen: setScreen,
    setSideTab: setSideTab,
    openSideTab: openSideTab,
    closeSide: closeSide,
    updateEmptyState: updateEmptyState,
    showDashboard: showDashboard,
    showLanding: showLanding,
    logoutToLanding: logoutToLanding,
    getUser: function(){ return { name: user.name, email: user.email }; },
    getRoomCode: function(){ return roomCode; },
    isInRoom: function(){ return !!roomCode; },
    isHost: function(){ return isHost; },
    getActiveProjectId: function(){ return activeProjectId; },
    getPeers: function(){ return Object.keys(peers || {}).map(function(id){ return peers[id] && peers[id].name; }).filter(Boolean); },
    getChat: function(){ return chatHistory.slice(); },
    setActiveProjectId: function(id){ activeProjectId = id || ""; },
    enterRoom: enterRoom,
    leaveRoom: leaveRoom,
    startProjectMeeting: startProjectMeeting,
    roomSend: roomSend,
    showToast: showToast,
    say: say,
    esc: esc,
    addSystemMsg: addSystemMsg,
    addChatMsg: addChatMsg,
    fmtFileSize: fmtFileSize,
    genCode: genCode
  };
})();

