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
 * "simulate teammate pointer" button stays a clearly-labelled local demo.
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

  var user = { name: "", email: "" };
  var roomCode = "";
  var shareStream = null, camStream = null, micStream = null, micOn = false;
  var pointerOn = false, drawOn = false, controlGranted = false, simRunning = false;
  /* In-browser pointer control (real, over the room channel): controlActive
     = I am controlling a colleague; controlGrantedTo = colleague I granted
     control to; controlRequestFrom = colleague asking me; controlTarget =
     colleague I asked. OS-mouse control is NOT part of this — Phase 2. */
  var controlActive = false, controlGrantedTo = "", controlRequestFrom = "", controlTarget = "";
  var drawing = false, lastX = 0, lastY = 0;
  var t0 = null, timerInt = null;
  var testStream = null;

  function say(html){ statusLine.innerHTML = html; }
  /* Any string that came from another participant (their display name above
     all) must be escaped before it goes anywhere near innerHTML. */
  function esc(s){
    return String(s == null ? "" : s).replace(/[&<>"']/g, function(c){
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  /* ---------- media state + visible failure alerts ---------- */
  var lastMediaAction = "";
  var inFrame = false;
  try { inFrame = window.self !== window.top; } catch(e){ inFrame = true; }

  function updateMediaState(){
    var live = !!(shareStream || camStream || remoteShareStream || remoteCamStream);
    $("liveBadge").classList.toggle("hidden", !live);
    $("sessionDot").classList.toggle("idle", !live);
    /* The stage shows ONLY a colleague's shared screen, big and complete.
       Cameras and my own share preview live in their own named tiles in the
       filmstrip below — never overlaid on the shared screen, never shown
       twice, and a tile vanishes completely when its stream stops. */
    stageEmpty.style.display = (!remoteShareStream && !shareStream) ? "flex" : "none";
    /* Layout fix (FS-ZOOM-2026-12-02): the "you are sharing" overlay lives
       inside the stage but must NEVER cover a colleague's share — it is
       hidden the moment any remote share appears, and it has
       pointer-events:none in CSS as a second guard. */
    $("stageMine").style.display = (!remoteShareStream && shareStream) ? "flex" : "none";
    $("tileMyShare").classList.toggle("on", !!shareStream);
    $("tileMyCam").classList.toggle("on", !!camStream);
    $("tileRemoteCam").classList.toggle("on", !!remoteCamStream);
    $("filmstrip").classList.toggle("show", !!(shareStream || camStream || remoteCamStream));
    /* Zoom toolbar: only while a colleague's share is live (the viewer is
       the one who needs it — the sharer zooms his own screen in his app). */
    var zt = $("zoomToolbar");
    if (zt) zt.classList.toggle("show", !!remoteShareStream);
    var xb = $("expandStageBtn");
    if (xb) xb.classList.toggle("show", !!remoteShareStream);
    updatePresenterPanel();
    layoutPointers();
  }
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
    countEl.textContent = "في الغرفة: " + (1 + ids.length) + (ids.length ? " — " + ids.length + " زميل" : " — أنت وحدك");
    chipsEl.innerHTML = "";
    function chip(name, id){
      var c = document.createElement("span"); c.className = "p-chip";
      var av = document.createElement("span");
      av.className = "avatar " + peerColor(id || clientId);
      av.textContent = (name || "؟").trim().charAt(0) || "؟";
      var t = document.createElement("span"); t.textContent = name || "مشارك";
      c.appendChild(av); c.appendChild(t);
      chipsEl.appendChild(c);
    }
    chip(user.name || "أنت", clientId);
    ids.forEach(function(id){ chip((peers[id] && peers[id].name) || "مشارك", id); });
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
      title = kind + " محجوبة من هاي النافذة";
      text = "المتصفح منع الوصول لأن الصفحة مفتوحة بدون اتصال آمن (HTTPS) أو داخل نافذة مدمجة. افتح رابط الأداة مباشرة بمتصفح Chrome أو Edge بنافذة كاملة وحاول مرة ثانية.";
    } else if (inFrame && (name === "NotAllowedError" || name === "SecurityError" || /permission|policy|denied|frame/i.test(msg))){
      title = "النافذة المدمجة منعت إذن " + kind;
      text = "ضغطت الزر ووصل الطلب للمتصفح، لكن الصفحة مفتوحة داخل إطار (داخل تطبيق أو نافذة مدمجة) وسياسة أذونات الإطار تمنع " + kind + ". الحل: افتح رابط الأداة مباشرة بمتصفح Chrome أو Edge بنافذة كاملة، واسمح بالإذن من أيقونة القفل بجنب شريط العنوان، وبعدها اضغط الزر مرة ثانية.";
    } else if (name === "NotAllowedError"){
      title = "انرفض إذن " + kind + " أو أُغلقت نافذة الطلب";
      text = "إذا أغلقت نافذة الاختيار أو السماح بالخطأ، اضغط «حاول مرة ثانية» واختار من جديد. وإذا ما ظهرت أي نافذة أصلًا، فالمتصفح حاجب الإذن لهذا الموقع: افتح إعدادات الموقع من أيقونة القفل بجنب شريط العنوان واسمح بـ" + kind + "، وبعدها حاول مرة ثانية.";
    } else if (name === "NotFoundError" || name === "OverconstrainedError"){
      title = "ما لقينا " + kind + " على هذا الجهاز";
      text = "تأكد إن الجهاز موصول وما محجوب من إعدادات نظام التشغيل، وبعدها اضغط «حاول مرة ثانية».";
    } else if (name === "NotReadableError" || name === "AbortError"){
      title = kind + " مشغولة بتطبيق ثاني";
      text = "سكّر التطبيقات اللي تستخدمها حاليًا (مثل Zoom أو تطبيق الكاميرا) وبعدها اضغط «حاول مرة ثانية».";
    } else {
      title = "ما اشتغلت " + kind + (name ? " — " + name : "");
      text = "صار خطأ غير متوقع أثناء طلب الإذن. إذا الصفحة مفتوحة داخل تطبيق أو نافذة مدمجة، افتح الرابط بمتصفح Chrome أو Edge مباشرة وحاول مرة ثانية.";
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
    if (/^\d{4,}$/.test(digits)) return "FS-" + digits;
    return s.length > 3 && s.indexOf("-") === -1 ? s : s;
  }
  function genCode(){
    var n = Math.floor(100000 + Math.random()*900000);
    return "FS-" + n;
  }
  $("createRoomBtn").addEventListener("click", function(){
    var prev = normalizeCode($("inCode").value);
    var c = genCode();
    var guard = 0;
    while (c === prev && guard++ < 10) c = genCode();
    $("inCode").value = c;
    $("fCode").classList.remove("invalid");
    $("inName").focus();
    $("createRoomBtn").textContent = "رمز غرفتك الجديدة: " + c + " — اكتب اسمك وإيميلك وادخل";
  });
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
        $("createRoomBtn").textContent = "+ إنشاء غرفة جديدة برمز خاص";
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
  /* The room channel is a shared broadcast bus keyed by the code itself —
     every member receives every message directly, so there is no host to
     relay through and no relay step. Kept as a no-op for older call sites. */
  function relayToOtherPeers(msg, exceptPeerId){}
  function setSyncStatus(on, text){
    var el = $("syncStatus");
    if (el) el.classList.toggle("on", !!on);
    if ($("syncStatusText")) $("syncStatusText").textContent = text;
  }
  function peerStateText(p){
    if (p.sharing) return "يشارك شاشته الآن — متصل";
    if (p.cam) return "الكاميرا شغالة — متصل";
    return "متصل — يشاهد الشاشة";
  }
  function renderPeers(){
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
    ids.forEach(function(id, idx){
      var p = peers[id];
      var row = document.createElement("div"); row.className = "person";
      var av = document.createElement("div");
      av.className = "avatar " + peerColor(id);
      av.textContent = (p.name || "؟").trim().charAt(0) || "؟";
      var meta = document.createElement("div"); meta.className = "meta";
      var b = document.createElement("b"); b.textContent = p.name || "مشارك";
      var s = document.createElement("span"); s.textContent = peerStateText(p);
      meta.appendChild(b); meta.appendChild(s);
      var dot = document.createElement("span"); dot.className = "sdot";
      row.appendChild(av); row.appendChild(meta); row.appendChild(dot);
      list.appendChild(row);
    });
    var total = 1 + ids.length;
    $("partCount").textContent = String(total);
    var waiting = $("waitingRow");
    if (waiting) waiting.style.display = ids.length ? "none" : "flex";
    if (ids.length) setSyncStatus(true, "المزامنة: متصلة — " + total + " مشارك بنفس الغرفة " + roomCode);
    else if (wsJoined) setSyncStatus(true, "المزامنة: متصل بغرفة " + roomCode + " على خادم الشركة — بانتظار مشارك يدخل بنفس الرمز");
    var alone = $("aloneCard");
    if (alone) alone.classList.toggle("show", ids.length === 0);
    if (remoteSrc.cam && peers[remoteSrc.cam]){
      $("remoteCamName").textContent = peers[remoteSrc.cam].name || "زميلك";
      var ra = $("remoteCamAvatar");
      ra.textContent = (peers[remoteSrc.cam].name || "؟").trim().charAt(0) || "؟";
      ra.className = "avatar " + peerColor(remoteSrc.cam);
    }
    if (shareStream) updatePresenterChips();
    if (isCompanion) renderPopoutChips(ids);
    refreshShareWait();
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
    var msg = { type: "presence", sharing: !!shareStream, cam: !!camStream };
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
      if (remoteSrc.share === d.from) clearRemoteKind("share");
      if (remoteSrc.cam === d.from) clearRemoteKind("cam");
      if (peers[d.from]){
        var leaver = peers[d.from].name || "مشارك";
        delete peers[d.from]; renderPeers();
        addSystemMsg("غادر " + leaver + " الغرفة.");
      }
      return;
    }
    if (d.type === "stream-stop"){
      if (remoteSrc[d.kind] === d.from) clearRemoteKind(d.kind);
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
    if (d.type === "pointer"){
      var phost = pointerHost();
      var prect = videoRectIn(phost.box, phost.video);
      matePtr.style.left = (prect.left + (d.x || 0) * prect.width) + "px";
      matePtr.style.top = (prect.top + (d.y || 0) * prect.height) + "px";
      $("matePtrTag").textContent = (d.name || "زميلك") + (d.controlling ? " — يتحكم" : " — يأشّر");
      matePtr.classList.add("show");
      clearTimeout(handleRoomData._ptrT);
      handleRoomData._ptrT = setTimeout(function(){ matePtr.classList.remove("show"); }, 4000);
      relayToOtherPeers(d, fromPeerId);
      return;
    }
    if (d.type === "draw"){
      /* REAL in this build: drawing strokes travel over the room channel
         (unlike the preview artifact, where drawing was local-only). A
         segment is drawn once per message id — the same stroke can arrive
         over both transports (BroadcastChannel + server). */
      if (d.mid){ if (seenDraw[d.mid]) return; seenDraw[d.mid] = 1; }
      var dr = videoRectIn(pointerHost().box, $("remoteVideo"));
      var fx = dr.left + (d.from2.x || 0) * dr.width, fy = dr.top + (d.from2.y || 0) * dr.height;
      var tx = dr.left + (d.to.x || 0) * dr.width, ty = dr.top + (d.to.y || 0) * dr.height;
      ctx.strokeStyle = "#e3c878"; ctx.lineWidth = 3.5; ctx.lineCap = "round"; ctx.lineJoin = "round";
      ctx.beginPath(); ctx.moveTo(fx, fy); ctx.lineTo(tx, ty); ctx.stroke();
      return;
    }
    if (d.type === "draw-clear"){
      if (d.mid){ if (seenDraw[d.mid]) return; seenDraw[d.mid] = 1; }
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }
    if (d.type === "control-request"){
      /* Real request over the room channel: only the addressed peer answers.
         (The preview artifact opened this dialog locally as a simulation.) */
      if (d.to !== clientId) return;
      controlRequestFrom = d.from;
      $("dlgText").textContent = (d.name || "زميلك") + " يطلب التحكم بمؤشرك داخل المتصفح حتى يساعدك مباشرة على شاشتك. إذا وافقت، مؤشره يظهر عندك بعلامة «يتحكم» ونقراته تظهر وميض على شاشتك — وتقدر توقف التحكم بأي لحظة من زر «إيقاف التحكم فورًا».";
      $("dialogBack").classList.add("show");
      return;
    }
    if (d.type === "control-response"){
      if (d.to !== clientId) return;
      if (d.approved){
        controlActive = true;
        say("<strong>تمت الموافقة — أنت تتحكم الآن.</strong> مؤشرك يظهر عند زميلك بعلامة «يتحكم»، ونقراتك تظهر وميض على شاشته. أوقف التحكم بأي لحظة من زر «إيقاف التحكم فورًا» بلوحة الصلاحيات.");
        showTag("أنت تتحكم الآن — مؤشرك مسيطر");
      } else {
        controlTarget = "";
        say("انرفض طلب التحكم. المؤشر المباشر والرسم يشتغلون بدون أي صلاحية تحكم — آمن وكافٍ لأغلب الشغل.");
      }
      return;
    }
    if (d.type === "control-stop"){
      if (d.to !== clientId) return;
      if (controlGrantedTo === d.from || controlGranted){
        controlGranted = false; controlGrantedTo = "";
        var ps0 = $("permState");
        ps0.classList.remove("granted");
        ps0.textContent = "التحكم غير مفعّل. أي شخص يطلب التحكم، ما يقدر يحرّك ماوسك إلا بعد ما توافق أنت من نافذة تأكيد.";
        $("revokeBtn").disabled = true;
        renderPeers();
        say("انوقف التحكم فورًا ورجعت السيطرة الكاملة إلك.");
      }
      if (controlActive){
        controlActive = false; controlTarget = "";
        say("أوقف زميلك التحكم — رجع مؤشرك مؤشر عادي.");
      }
      return;
    }
    if (d.type === "ping"){
      var pingHost = pointerHost();
      var pingRect = videoRectIn(pingHost.box, pingHost.video);
      spawnPingPx(pingHost.box, pingRect.left + (d.x || 0) * pingRect.width, pingRect.top + (d.y || 0) * pingRect.height, "blue");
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
      viaWs: !!(d._viaWs || prevPeer.viaWs)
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
      if ((d.sharing && !remoteShareStream) || (d.cam && !remoteCamStream)) wantAllFrom(d.from);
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
      if (d.type !== "heartbeat") addSystemMsg("انضم " + (d.name || "مشارك") + " إلى الغرفة " + roomCode + ".");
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
      out = { type: "pointer", cid: clientId, x: msg.x, y: msg.y, controlling: !!msg.controlling };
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
    } else {
      return;
    }
    wsSend(out);
  }
  function upsertServerPeer(sid, name, silent){
    if (!sid) return;
    var isNew = !peers[sid];
    var prev = peers[sid] || {};
    peers[sid] = {
      name: name || prev.name || "مشارك",
      sharing: !!prev.sharing, cam: !!prev.cam, lastSeen: Date.now(),
      cid: prev.cid || "", sid: sid, viaWs: true
    };
    renderPeers();
    if (isNew && !silent){
      addSystemMsg("انضم " + (name || "مشارك") + " إلى الغرفة " + roomCode + ".");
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
      setSyncStatus(true, "المزامنة بين الأجهزة: متصل بخادم اجتماعات الشركة — نفس الرمز = نفس الغرفة " + roomCode + " على أي جهاز");
      addSystemMsg("اتصلت بغرفة " + roomCode + " على خادم اجتماعات الشركة الخاص. كل من يدخل بنفس الرمز — موبايل أو كمبيوتر — يدخل هاي الغرفة نفسها ويظهر هنا.");
      (d.peers || []).forEach(function(p){ upsertServerPeer(p.id, p.name, true); });
      renderPeers();
      announcePresence();
      Object.keys(peers).forEach(function(k){
        var p = peers[k];
        if (p && p.viaWs && p.sid === k){
          if (shareStream) startOutgoing(k, shareStream, "share");
          if (camStream) startOutgoing(k, camStream, "cam");
          if (micStream && micOn) startOutgoing(k, micStream, "mic");
        }
      });
      /* Companion: ask every real peer for their tracks (it has none to push). */
      if (isCompanion) Object.keys(peers).forEach(function(k){ wantAllFrom(k); });
      return;
    }
    if (d.type === "peer-joined"){
      var pj = d.peer || {};
      upsertServerPeer(pj.id, pj.name, false);
      announcePresence();
      if (isCompanion && pj.id) wantAllFrom(pj.id);
      return;
    }
    if (d.type === "peer-left"){
      var leftName = (peers[d.id] && peers[d.id].name) || d.name || "مشارك";
      closePeerSigs(d.id);
      if (remoteSrc.share === d.id) clearRemoteKind("share");
      if (remoteSrc.cam === d.id) clearRemoteKind("cam");
      if (remoteSrc.mic === d.id) clearRemoteKind("mic");
      Object.keys(peers).forEach(function(k){ if (k === d.id || peers[k].sid === d.id) delete peers[k]; });
      renderPeers();
      addSystemMsg("غادر " + leftName + " الغرفة.");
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
    if (d.type === "pointer"){
      handleRoomData({ type: "pointer", from: d.cid || d.from, name: d.fromName || d.name || "مشارك", x: d.x, y: d.y, code: roomCode });
      return;
    }
    if (d.type === "pointer-click"){
      handleRoomData({ type: "ping", from: d.cid || d.from, x: d.x, y: d.y, code: roomCode });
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
    setSyncStatus(false, "المزامنة بين الأجهزة: جاري الاتصال بخادم اجتماعات الشركة…");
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
      wsSend({ type: "join", room: roomCode, name: user.name, email: user.email, role: isCompanion ? "companion" : "member" });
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
        setSyncStatus(false, "المزامنة بين الأجهزة: انقطع الاتصال بخادم الشركة — جاري إعادة الربط بنفس الغرفة " + roomCode + "…");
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
  /* Owner side: push one local stream kind to one peer. A healthy connection
     for the same stream is left alone (re-creating it mid-negotiation used
     to strand the receiver on the waiting screen); a failed one re-offers
     itself once, and a peer can force a fresh push with a "want" message. */
  function startOutgoing(peerId, stream, kind, force){
    if (!stream || !peerId || peerId === clientId) return;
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
    pc.onicecandidate = function(ev){
      if (ev.candidate) sendSignal(peerId, kind, "ice", { candidate: ev.candidate.toJSON(), flow: "offer" });
    };
    pc.onconnectionstatechange = function(){
      if (sigConns[key] !== pc) return;
      if (pc.connectionState === "failed"){
        closeSig(key);
        setTimeout(function(){
          var cur = localStreamFor(kind);
          if (cur && cur.id === stream.id && peers[peerId]) startOutgoing(peerId, cur, kind, true);
        }, 1800);
      }
    };
    pc.createOffer().then(function(offer){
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
        if (pc.connectionState === "failed"){
          if (remoteSrc[d.kind] === d.from) clearRemoteKind(d.kind);
          maybeAutoWant(d.kind, d.from);
        } else if (pc.connectionState === "closed" && remoteSrc[d.kind] === d.from){
          clearRemoteKind(d.kind);
        }
      };
      pc.setRemoteDescription(new RTCSessionDescription(d.sdp)).then(function(){
        flushIce(inKey, pc);
        return pc.createAnswer();
      }).then(function(ans){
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
  function attachRemoteStream(fromId, kind, stream, fromName){
    var who = fromName || (peers[fromId] && peers[fromId].name) || "زميلك";
    if (kind === "mic"){
      var au = $("remoteAudio");
      if (!au){ au = document.createElement("audio"); au.id = "remoteAudio"; au.autoplay = true; document.body.appendChild(au); }
      au.srcObject = stream;
      var ap = au.play(); if (ap && ap.catch) ap.catch(function(){});
      remoteSrc.mic = fromId;
      say("<strong>" + esc(who) + "</strong> شغّل مايكه — صوته واصلك بنفس الغرفة.");
      return;
    }
    if (kind === "cam"){
      remoteCamStream = stream; remoteSrc.cam = fromId;
      var cv = $("remoteCamVideo");
      cv.srcObject = stream;
      var cp = cv.play(); if (cp && cp.catch) cp.catch(function(){});
      $("remoteCamName").textContent = who;
      var ra2 = $("remoteCamAvatar");
      ra2.textContent = (who || "؟").trim().charAt(0) || "؟";
      ra2.className = "avatar " + peerColor(fromId);
      say("<strong>" + esc(who) + "</strong> شغّل كامرته — صورته ظاهرة عندك هسه ببلاطة وحدها مكتوب عليها اسمه.");
    } else {
      remoteShareStream = stream; remoteSrc.share = fromId;
      var rv = $("remoteVideo");
      rv.srcObject = stream; rv.style.display = "block";
      var rp = rv.play(); if (rp && rp.catch) rp.catch(function(){});
      var sn = $("stageShareName");
      sn.textContent = who + " — يشارك الشاشة";
      sn.classList.add("show");
      showTag(who + " — مشاركة الشاشة");
      say("<strong>" + esc(who) + "</strong> يشارك شاشته — وصل بث شاشته، جاري إظهار الصورة كاملة على المسرح…");
    }
    updateMediaState();
    refreshShareWait();
  }
  function clearRemoteKind(kind){
    if (kind === "cam"){
      remoteCamStream = null; remoteSrc.cam = "";
      var cv = $("remoteCamVideo"); if (cv) cv.srcObject = null;
    } else if (kind === "share"){
      remoteShareStream = null; remoteSrc.share = "";
      var rv = $("remoteVideo"); if (rv){ rv.srcObject = null; rv.style.display = "none"; }
      var sn = $("stageShareName"); if (sn) sn.classList.remove("show");
    } else if (kind === "mic"){
      remoteSrc.mic = "";
      var au = $("remoteAudio"); if (au) au.srcObject = null;
    }
    updateMediaState();
    refreshShareWait();
  }
  function clearRemoteMedia(){
    remoteShareStream = null; remoteCamStream = null;
    remoteSrc = { share: "", cam: "", mic: remoteSrc.mic || "" };
    var rv = $("remoteVideo"); if (rv){ rv.srcObject = null; rv.style.display = "none"; }
    var cv = $("remoteCamVideo"); if (cv) cv.srcObject = null;
    var sn2 = $("stageShareName"); if (sn2) sn2.classList.remove("show");
    var sw = $("shareWait"); if (sw) sw.classList.remove("show");
    shareWaitSince = 0; shareWaitPeer = "";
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
      if (el.classList.contains("show")) say("<strong>وصلت الشاشة.</strong> صورة شاشة " + esc(sharerName || "زميلك") + " ظاهرة عندك الآن كاملة وواضحة على المسرح.");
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
      $("shareWaitTitle").textContent = "وصلت إشارة الشاشة لكن الصورة لم تظهر بعد…";
      $("shareWaitText").textContent = "الاتصال والمؤشر واصلان، لكن فريمات الشاشة نفسها لم تصل بعد. جاري طلب إعادة الإرسال تلقائيًا — أو اضغط الزر الآن. إذا تكررت، خلي زميلك يوقف المشاركة ويعيدها، وتأكدوا أن الشبكة مستقرة.";
    } else {
      $("shareWaitTitle").textContent = (sharerName || "زميلك") + " يشارك شاشته الآن — بانتظار وصول الصورة…";
      $("shareWaitText").textContent = "وصل إعلان المشاركة والمؤشر يتحرك، لكن بث الشاشة نفسه لم يصل بعد. جاري طلب إعادة الإرسال تلقائيًا — أو اضغط الزر الآن.";
    }
    el.classList.add("show");
    if (now - shareWaitSince > 3500) maybeAutoWant("share", shareWaitPeer);
  }
  function addSystemMsg(text){
    var d = document.createElement("div"); d.className = "msg";
    var b = document.createElement("b"); b.textContent = "النظام";
    d.appendChild(b); d.appendChild(document.createTextNode(text));
    $("chatLog").appendChild(d); $("chatLog").scrollTop = $("chatLog").scrollHeight;
  }
  function addChatMsg(name, text, mine){
    var d = document.createElement("div"); d.className = "msg";
    var b = document.createElement("b"); b.textContent = mine ? name + " — أنت" : name;
    d.appendChild(b); d.appendChild(document.createTextNode(text));
    $("chatLog").appendChild(d); $("chatLog").scrollTop = $("chatLog").scrollHeight;
  }
  window.addEventListener("beforeunload", function(){ roomSend({ type: "leave" }); });

  /* ---------- join flow ---------- */
  function fieldValid(fieldEl, ok){ fieldEl.classList.toggle("invalid", !ok); return ok; }
  function enterRoom(name, email, code){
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
    $("userAvatar").textContent = initial;
    $("meAvatar").textContent = initial;
    $("userChipName").textContent = name;
    $("meName").textContent = name + " — أنت";
    $("myPtrTag").textContent = name + " — أنت تأشّر";
    $("roomCodeChip").textContent = roomCode;
    $("aloneCode").textContent = roomCode;
    $("myCamName").textContent = name + " — أنت";
    $("myCamAvatar").textContent = initial;
    $("waitHint").textContent = "شارك رمز الغرفة " + roomCode + " ويا زميلك حتى يدخل من جهازه — يظهر هنا أول ما ينضم فعليًا.";
    if (testStream){
      testStream.getTracks().forEach(function(t){ t.stop(); }); testStream = null;
      var tv = $("testVideo"); tv.srcObject = null; tv.style.display = "none";
      $("testCamBtn").textContent = "اختبار الكاميرا قبل الدخول";
    }
    updateMediaState();
    $("lobbyView").classList.add("hidden");
    $("roomView").classList.add("show");
    window.scrollTo(0, 0);
    fitCanvas();
    t0 = Date.now();
    if (timerInt) clearInterval(timerInt);
    timerInt = setInterval(tickTimer, 1000); tickTimer();
    setupRoomSync();
    say("<strong>أهلًا بيك، " + esc(name) + ".</strong> أنت داخل الغرفة <strong>" + esc(roomCode) + "</strong> وجاري ربطك بيها عبر الأجهزة — شارة «المزامنة» فوق تتحول لمتصلة أول ما يكتمل الربط. أي واحد يفتح نفس الرابط من موبايله أو كمبيوتره ويدخل بنفس الرمز <strong>" + esc(roomCode) + "</strong> يدخل هاي الغرفة نفسها، يظهر اسمه بقائمة المشاركين فورًا، وتشوفون شاشات بعض وتسمعون بعض. اضغط «شارك شاشتك» أو «الكاميرا» أو «المايك» وكلها توصل للبقية بنفس اللحظة.");
    addSystemMsg("انضم " + name + " إلى الغرفة " + roomCode + ".");
  }
  function tickTimer(){
    if (!t0) return;
    var s = Math.floor((Date.now()-t0)/1000), h = Math.floor(s/3600), m = Math.floor((s%3600)/60), ss = s%60;
    function p(n){ return (n<10?"0":"")+n; }
    $("timer").textContent = (h>0 ? p(h)+":" : "") + p(m) + ":" + p(ss);
  }
  $("joinForm").addEventListener("submit", function(ev){
    ev.preventDefault();
    var name = $("inName").value.trim();
    var email = $("inEmail").value.trim();
    var code = $("inCode").value.trim();
    var okName = fieldValid($("fName"), name.length >= 2);
    var okEmail = fieldValid($("fEmail"), /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
    var okCode = fieldValid($("fCode"), normalizeCode(code).length >= 4);
    if (okName && okEmail && okCode) enterRoom(name, email, normalizeCode(code));
  });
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

  /* ---------- lobby camera test ---------- */
  $("testCamBtn").addEventListener("click", function(){
    var vid = $("testVideo"), st = $("testStatus"), btn = $("testCamBtn");
    if (testStream){
      testStream.getTracks().forEach(function(t){ t.stop(); }); testStream = null;
      vid.srcObject = null; vid.style.display = "none";
      btn.textContent = "اختبار الكاميرا قبل الدخول";
      st.textContent = "انطفأت كاميرا الاختبار.";
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){
      st.textContent = "الكاميرا غير متاحة بهاي النافذة — المتصفح أو الإطار المدمج مانعها. افتح رابط الأداة بمتصفح Chrome أو Edge بنافذة كاملة وحاول مرة ثانية.";
      return;
    }
    st.textContent = "جاري طلب إذن الكاميرا… اضغط «سماح» بالنافذة اللي تظهر هسه.";
    var req;
    try { req = navigator.mediaDevices.getUserMedia({ video: true, audio: false }); }
    catch(err){ st.textContent = "انمنع طلب الكاميرا من هاي النافذة قبل ما يوصل للمتصفح. افتح رابط الأداة بمتصفح Chrome مباشرة وحاول مرة ثانية."; return; }
    Promise.resolve(req).then(function(stream){
      testStream = stream; vid.srcObject = stream; vid.style.display = "block";
      var p = vid.play(); if (p && p.catch) p.catch(function(){});
      btn.textContent = "إيقاف اختبار الكاميرا";
      st.innerHTML = "<strong>الكاميرا تعمل — صورتك ظاهرة فوق.</strong> داخل الغرفة اضغط زر «الكاميرا» وراح تشتغل بنفس الطريقة.";
    }).catch(function(err){
      var n = err && err.name ? err.name : "";
      st.textContent = (n === "NotAllowedError" || n === "SecurityError")
        ? "انرفض إذن الكاميرا أو النافذة المدمجة منعتها قبل ما يظهر أي طلب. افتح رابط الأداة بمتصفح Chrome مباشرة، واسمح بالكاميرا من أيقونة القفل بجنب شريط العنوان، وبعدها حاول مرة ثانية."
        : "ما اشتغلت الكاميرا (" + (n || "خطأ غير معروف") + "). تأكد إنها مو مشغولة بتطبيق ثاني، أو افتح الرابط بمتصفح Chrome وحاول مرة ثانية.";
    });
  });

  function leaveRoom(){
    teardownRoomSync(true);
    stopAllMedia();
    clearRemoteMedia();
    if (stageCard) stageCard.classList.remove("theatre");
    if (timerInt) clearInterval(timerInt); t0 = null; $("timer").textContent = "00:00";
    $("partCount").textContent = "1";
    if ($("peersList")) $("peersList").innerHTML = "";
    var wr = $("waitingRow"); if (wr) wr.style.display = "flex";
    setSyncStatus(false, "المزامنة: غير متصلة");
    try {
      var qs3 = new URLSearchParams(window.location.search || "");
      qs3.delete("room");
      var rest3 = qs3.toString();
      window.history.replaceState(null, "", rest3 ? "?" + rest3 : window.location.pathname);
    } catch(e){}
    roomCode = "";
    $("roomView").classList.remove("show");
    $("lobbyView").classList.remove("hidden");
    window.scrollTo(0, 0);
  }
  $("leaveBtn").addEventListener("click", leaveRoom);

  /* ---------- canvas ---------- */
  function fitCanvas(){
    var r = stage.getBoundingClientRect();
    if (r.width < 4) return;
    var keep = null;
    if (canvas.width > 2) { keep = document.createElement("canvas"); keep.width = canvas.width; keep.height = canvas.height; keep.getContext("2d").drawImage(canvas,0,0); }
    canvas.width = Math.round(r.width); canvas.height = Math.round(r.height);
    if (keep) ctx.drawImage(keep, 0, 0, canvas.width, canvas.height);
  }
  window.addEventListener("resize", fitCanvas);

  /* ---------- helpers ---------- */
  /* The presentation surface is the one shared screen both sides point at:
     on the receiver it is the stage (the colleague's share, big); on the
     sharer it is the small "your screen" preview tile. Pointer overlays live
     inside whichever surface is active, and coordinates are normalized to
     the video's actually-displayed rectangle (letterbox-corrected), so a
     pointer lands on the exact same spot of the same screen on both sides,
     in both directions, with the owner's name and color. */
  function pointerHost(){
    /* FS-ZOOM-2026-12-02: pointers live INSIDE #stageInner (the scaled
       layer), so their px coordinates are in the inner box's unscaled
       coordinate system and scale visually with the zoom. */
    if (remoteShareStream) return { box: stageInner, video: $("remoteVideo") };
    if (shareStream) return { box: $("tileMyShare"), video: shareVideo };
    return { box: stageInner, video: null };
  }
  function layoutPointers(){
    var h = pointerHost();
    [myPtr, matePtr, ghostPtr].forEach(function(p){
      if (p && p.parentNode !== h.box) h.box.appendChild(p);
    });
    myPtr.classList.remove("show");
    matePtr.classList.remove("show");
    ghostPtr.classList.remove("show"); /* ghost is never shown in production:
      a controlling colleague's pointer is matePtr tagged "يتحكم" */
  }
  function videoRectIn(box, v){
    var w = box.clientWidth || 0, h = box.clientHeight || 0;
    if (!v || !v.videoWidth || !v.videoHeight || !w || !h) return { left: 0, top: 0, width: w, height: h };
    var s = Math.min(w / v.videoWidth, h / v.videoHeight);
    var vw = v.videoWidth * s, vh = v.videoHeight * s;
    return { left: (w - vw) / 2, top: (h - vh) / 2, width: vw, height: vh };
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

  /* ---------- screen share ---------- */
  function startShare(){
    if (isCompanion){ say("النافذة المرافقة للمشاهدة فقط — شارك شاشتك من النافذة الرئيسية للاجتماع."); return; }
    hideMediaAlert();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia){
      failAlert("share", "مشاركة الشاشة غير متاحة بهاي النافذة",
        "ضغطت الزر، لكن المتصفح أو النافذة المدمجة اللي فاتحة الصفحة ما توفر مشاركة الشاشة أصلًا (getDisplayMedia غير موجودة) — ولهذا ما ظهر أي طلب إذن. مشاركة الشاشة تشتغل بس من متصفح Chrome أو Edge على الكمبيوتر بنافذة كاملة: افتح رابط الأداة هناك واضغط الزر مرة ثانية.");
      return;
    }
    say("جاري طلب إذن مشاركة الشاشة… اختار الشاشة أو النافذة من نافذة المتصفح اللي تظهر هسه.");
    $("shareBtnLabel").textContent = "جاري الطلب…";
    var req;
    try { req = navigator.mediaDevices.getDisplayMedia({ video: true, audio: false }); }
    catch(err){
      $("shareBtnLabel").textContent = "شارك شاشتك";
      mediaFail("share", "مشاركة الشاشة", err);
      return;
    }
    Promise.resolve(req).then(function(stream){
      shareStream = stream;
      shareVideo.srcObject = stream;
      var p = shareVideo.play(); if (p && p.catch) p.catch(function(){});
      $("shareBtnLabel").textContent = "إيقاف المشاركة";
      $("shareBtn").classList.add("active");
      $("hostState").textContent = "يشارك شاشته الآن";
      updateMediaState();
      broadcastLocalStream(stream, "share");
      announcePresence();
      showTag("أنت مباشر — مشاركة الشاشة تعمل");
      say("<strong>أنت مباشر الآن — تشارك شاشتك فعليًا،</strong> وشاشتك توصل هسه لكل من داخل بنفس الغرفة من أي جهاز. فعّل «المؤشر المباشر» وحرّك الماوس فوق الشاشة حتى تأشّر عندهم بنفس المكان.");
      var track = stream.getVideoTracks()[0];
      if (track) track.addEventListener("ended", stopShare);
    }).catch(function(err){
      $("shareBtnLabel").textContent = "شارك شاشتك";
      mediaFail("share", "مشاركة الشاشة", err);
    });
  }
  function stopShare(){
    stopBroadcastStream("share");
    if (shareStream){ shareStream.getTracks().forEach(function(t){ t.stop(); }); shareStream = null; }
    shareVideo.srcObject = null;
    $("shareBtnLabel").textContent = "شارك شاشتك";
    $("shareBtn").classList.remove("active");
    $("hostState").textContent = "متصل من هذا الجهاز";
    updateMediaState();
    announcePresence();
  }
  $("shareBtn").addEventListener("click", function(){ shareStream ? stopShare() : startShare(); });
  $("emptyShareBtn").addEventListener("click", startShare);
  $("shareWaitBtn").addEventListener("click", function(){
    if (shareWaitPeer){
      wantLog["share|" + shareWaitPeer] = { n: 0, at: 0 };
      roomSend({ type: "want", kind: "share", to: shareWaitPeer });
      say("طلبنا من زميلك إعادة إرسال شاشته — إذا ما وصلت خلال ثوانٍ، خليه يوقف المشاركة ويعيد تشغيلها.");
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
  $("copyCodeBtn").addEventListener("click", function(){ copyText(roomCode, "تم نسخ الرمز"); });
  /* Copy the current page link with this room in it (?room=…), so the
     colleague opens the exact same room straight from the link. */
  $("copyLinkBtn").addEventListener("click", function(){
    var qsL = new URLSearchParams(window.location.search || "");
    qsL.set("room", roomCode);
    copyText(window.location.origin + window.location.pathname + "?" + qsL.toString(), "تم نسخ رابط الغرفة");
  });
  /* Zoom-style rest: the toolbar fades back when the mouse rests and wakes
     on any movement — it never becomes unreachable, hover restores it. */
  var toolbarIdleT = null;
  function wakeToolbar(){
    var tb = $("toolbar");
    if (!tb) return;
    tb.classList.remove("idle");
    if (toolbarIdleT) clearTimeout(toolbarIdleT);
    toolbarIdleT = setTimeout(function(){ tb.classList.add("idle"); }, 4000);
  }
  document.addEventListener("mousemove", function(){ if (roomCode) wakeToolbar(); });
  document.addEventListener("touchstart", function(){ if (roomCode) wakeToolbar(); }, { passive: true });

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
    say("رجعت الشاشة لحجم الملاءمة الكامل (100%).");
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
        say("<strong>المتصفح منع ملء الشاشة.</strong> جرّب من نافذة متصفح كاملة، أو استخدم زر «مسرح» — يكبّر المسرح لملء النافذة بدون إذن خاص.");
      });
    } catch(e){
      say("<strong>ملء الشاشة غير متاح بهاي النافذة.</strong> استخدم زر «مسرح» بدلًا منه — يكبّر المسرح لملء النافذة.");
    }
  });
  function setTheatre(on){
    if (!stageCard) return;
    stageCard.classList.toggle("theatre", !!on);
    var tl = $("theatreLabel");
    if (tl) tl.textContent = on ? "خروج من المسرح" : "مسرح";
    var xl = $("expandStageLabel");
    if (xl) xl.textContent = on ? "تصغير" : "تكبير الشاشة";
    var xb2 = $("expandStageBtn");
    if (xb2) xb2.setAttribute("aria-label", on ? "تصغير الشاشة" : "تكبير الشاشة");
    if (on) say("وضع المسرح: المسرح يملأ النافذة كلها — اضغط «خروج من المسرح» أو نقرة مزدوجة على الشاشة للرجوع.");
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
    if (!document.fullscreenElement) say("خرجت من ملء الشاشة.");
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
      say("ادخل الغرفة أولًا، وبعدها افتح النافذة المرافقة.");
      return;
    }
    var url = window.location.pathname + "?room=" + encodeURIComponent(roomCode) + "&popout=1";
    var w = null;
    try { w = window.open(url, "tfs-companion-" + roomCode, "width=420,height=640,menubar=no,toolbar=no,location=no,status=no,resizable=yes,scrollbars=no"); } catch(e){ w = null; }
    if (!w || w.closed){
      var msg = "المتصفح منع النافذة المنبثقة — اسمح بالنوافذ المنبثقة لهذا الموقع من أيقونة القفل بجنب شريط العنوان، وبعدها اضغط «نافذة عائمة» مرة ثانية.";
      say("<strong>ما انفتحت النافذة المرافقة.</strong> " + msg);
      var st = $("presenterStatus"); if (st) st.textContent = msg;
      return;
    }
    try { if (w.focus) w.focus(); } catch(e){}
    say("انفتحت النافذة المرافقة — ترافقك بين التبويبات: شاشتك ومؤشرات زملائك ظاهرة فيها، وتكدر تكبّرها وتصغّرها مثل أي نافذة.");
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
  });
  $("presenterPipBtn").addEventListener("click", function(){
    var v = $("presenterShareVideo");
    var st = $("presenterStatus");
    function pipFail(msg){
      if (st) st.textContent = msg;
      say("<strong>النافذة العائمة ما اشتغلت.</strong> " + msg);
    }
    if (!v || !shareStream){
      pipFail("ما فيه مشاركة شاشة شغالة الآن.");
      return;
    }
    if (document.pictureInPictureElement){
      document.exitPictureInPicture().catch(function(){});
      if (st) st.textContent = "أُغلقت النافذة العائمة.";
      return;
    }
    if (!v.requestPictureInPicture){
      pipFail("متصفحك ما يدعم النافذة العائمة (PiP). استخدم Chrome أو Edge على الكمبيوتر — ولوحة المشارِك نفسها تضل ظاهرة داخل صفحة الاجتماع.");
      return;
    }
    try {
      var pr = v.requestPictureInPicture();
      if (pr && pr.then) pr.then(function(){
        if (st) st.textContent = "النافذة العائمة شغالة — الشاشة تضل ظاهرة حتى لو رحت لتطبيق ثاني.";
      }).catch(function(err){
        pipFail("المتصفح رفض النافذة العائمة (" + (err && err.name ? err.name : "خطأ") + "). جرّب من نافذة متصفح كاملة، أو خلّ صفحة الاجتماع مفتوحة بتبويب جنب شغلك.");
      });
    } catch(err){
      pipFail("المتصفح رفض النافذة العائمة. جرّب من نافذة متصفح كاملة.");
    }
  });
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
    $("camBtnLabel").textContent = "الكاميرا"; $("camBtn").classList.remove("active"); $("camBtn").classList.add("off");
    updateMediaState();
    announcePresence();
    say("انطفأت الكاميرا.");
  }
  function startCamera(){
    if (isCompanion){ say("النافذة المرافقة للمشاهدة فقط — شغّل الكاميرا من النافذة الرئيسية للاجتماع."); return; }
    hideMediaAlert();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){
      failAlert("cam", "الكاميرا غير متاحة بهاي النافذة",
        "ضغطت الزر، لكن المتصفح أو النافذة المدمجة اللي فاتحة الصفحة ما توفر الوصول للكاميرا أصلًا — ولهذا ما ظهر أي طلب إذن. افتح رابط الأداة بمتصفح Chrome أو Edge بنافذة كاملة، واسمح بالكاميرا من أيقونة القفل بجنب شريط العنوان، وبعدها اضغط الزر مرة ثانية.");
      return;
    }
    say("جاري طلب إذن الكاميرا… إذا ظهرت نافذة سماح اضغط «سماح / Allow».");
    $("camBtnLabel").textContent = "جاري الطلب…";
    var req;
    try { req = navigator.mediaDevices.getUserMedia({ video: true, audio: false }); }
    catch(err){
      $("camBtnLabel").textContent = "الكاميرا";
      mediaFail("cam", "الكاميرا", err);
      return;
    }
    Promise.resolve(req).then(function(stream){
      camStream = stream; camVideo.srcObject = stream;
      var p = camVideo.play(); if (p && p.catch) p.catch(function(){});
      $("camBtnLabel").textContent = "إيقاف الكاميرا"; $("camBtn").classList.add("active"); $("camBtn").classList.remove("off");
      updateMediaState();
      broadcastLocalStream(stream, "cam");
      announcePresence();
      showTag("أنت مباشر — الكاميرا تعمل");
      say("<strong>أنت مباشر الآن — الكاميرا شغالة،</strong> وصورتك توصل هسه لكل من داخل بنفس الغرفة من أي جهاز، وتظهر صورتك هنا على جهازك بنفس الوقت.");
      var track = stream.getVideoTracks()[0];
      if (track) track.addEventListener("ended", stopCamera);
    }).catch(function(err){
      $("camBtnLabel").textContent = "الكاميرا";
      mediaFail("cam", "الكاميرا", err);
    });
  }
  $("camBtn").addEventListener("click", function(){ camStream ? stopCamera() : startCamera(); });
  $("emptyCamBtn").addEventListener("click", function(){ camStream ? stopCamera() : startCamera(); });

  /* ---------- mic ---------- */
  function stopMic(){
    stopBroadcastStream("mic");
    if (micStream){ micStream.getTracks().forEach(function(t){ t.stop(); }); micStream = null; }
    micOn = false; $("micBtnLabel").textContent = "المايك"; $("micBtn").classList.remove("active"); $("micBtn").classList.add("off");
    say("المايك مطفي.");
  }
  function startMic(){
    if (isCompanion){ say("النافذة المرافقة للمشاهدة فقط — شغّل المايك من النافذة الرئيسية للاجتماع."); return; }
    hideMediaAlert();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){
      failAlert("mic", "المايك غير متاح بهاي النافذة",
        "ضغطت الزر، لكن المتصفح أو النافذة المدمجة اللي فاتحة الصفحة ما توفر الوصول للمايك أصلًا — ولهذا ما ظهر أي طلب إذن. افتح رابط الأداة بمتصفح Chrome أو Edge بنافذة كاملة واسمح بالمايك من أيقونة القفل، وبعدها حاول مرة ثانية.");
      return;
    }
    say("جاري طلب إذن المايك… إذا ظهرت نافذة سماح اضغط «سماح / Allow».");
    var req;
    try { req = navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch(err){ mediaFail("mic", "المايك", err); return; }
    Promise.resolve(req).then(function(stream){
      micStream = stream; micOn = true;
      $("micBtnLabel").textContent = "كتم المايك"; $("micBtn").classList.add("active"); $("micBtn").classList.remove("off");
      broadcastLocalStream(stream, "mic");
      say("<strong>المايك شغال.</strong> صوتك يوصل هسه لكل من داخل بنفس الغرفة من أي جهاز عبر نفس اتصال الغرفة.");
    }).catch(function(err){ mediaFail("mic", "المايك", err); });
  }
  $("micBtn").addEventListener("click", function(){ micOn ? stopMic() : startMic(); });

  /* ---------- live pointer ---------- */
  function setPointer(on){
    pointerOn = on;
    $("ptrBtn").classList.toggle("active-gold", on);
    $("ptrBtn").setAttribute("aria-pressed", on ? "true" : "false");
    stage.classList.toggle("hide-cursor", on);
    coordChip.classList.toggle("show", on);
    if (!on) myPtr.classList.remove("show");
    say(on ? "<strong>المؤشر المباشر مفعّل.</strong> مؤشرك يظهر باسم «" + esc(user.name || "أنت") + "» — حرّك فوق الشاشة واضغط أي مكان حتى تسوي وميض تنبيه عند الطرف الثاني."
           : "المؤشر المباشر مطفي.");
  }
  $("ptrBtn").addEventListener("click", function(){ setPointer(!pointerOn); });

  stage.addEventListener("pointermove", function(e){
    var pos = stagePos(e);
    var onStage = pointerHost().box === stageInner;
    if (pointerOn && onStage){
      myPtr.style.left = pos.x + "px"; myPtr.style.top = pos.y + "px";
      myPtr.classList.add("show");
      coordChip.textContent = "x: " + pos.nx.toFixed(3) + " · y: " + pos.ny.toFixed(3);
      var now = Date.now();
      if (now - lastPtrSent > 45){
        lastPtrSent = now;
        var nv = normToVideo(pos, stageInner, pointerHost().video);
        roomSend({ type: "pointer", x: nv.x, y: nv.y, controlling: controlActive });
      }
    }
    if (drawing && drawOn){
      ctx.strokeStyle = "#e3c878"; ctx.lineWidth = 3.5; ctx.lineCap = "round"; ctx.lineJoin = "round";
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
    myPtr.classList.remove("show");
    ghostPtr.classList.remove("show");
    drawing = false;
  });
  stage.addEventListener("pointerdown", function(e){
    var pos = stagePos(e);
    if (drawOn){
      drawing = true; lastX = pos.x; lastY = pos.y;
      ctx.fillStyle = "#e3c878"; ctx.beginPath(); ctx.arc(pos.x, pos.y, 1.8, 0, 7); ctx.fill();
    } else if (pointerOn){
      spawnPing(pos.nx, pos.ny, "");
      var nv2 = normToVideo(pos, stageInner, pointerHost().video);
      roomSend({ type: "ping", x: nv2.x, y: nv2.y });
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
    var pos = boxPos(e, myShareTile);
    if (pointerOn){
      myPtr.style.left = pos.x + "px"; myPtr.style.top = pos.y + "px";
      myPtr.classList.add("show");
      var now = Date.now();
      if (now - lastPtrSent > 45){
        lastPtrSent = now;
        var nv = normToVideo(pos, myShareTile, shareVideo);
        roomSend({ type: "pointer", x: nv.x, y: nv.y, controlling: controlActive });
      }
    }
  });
  myShareTile.addEventListener("pointerleave", function(){
    myPtr.classList.remove("show");
    ghostPtr.classList.remove("show");
  });
  myShareTile.addEventListener("pointerdown", function(e){
    if (!shareStream || !pointerOn) return;
    var pos = boxPos(e, myShareTile);
    var nv = normToVideo(pos, myShareTile, shareVideo);
    spawnPingPx(myShareTile, pos.x, pos.y, "");
    roomSend({ type: "ping", x: nv.x, y: nv.y });
  });

  /* ---------- drawing ---------- */
  $("drawBtn").addEventListener("click", function(){
    drawOn = !drawOn;
    canvas.classList.toggle("on", drawOn);
    $("drawBtn").classList.toggle("active-gold", drawOn);
    $("drawBtn").setAttribute("aria-pressed", drawOn ? "true" : "false");
    if (drawOn && pointerOn) setPointer(false);
    say(drawOn ? "<strong>وضع الرسم مفعّل.</strong> اسحب فوق الشاشة حتى ترسم خطوط توضيحية." : "وضع الرسم مطفي.");
  });
  $("clearBtn").addEventListener("click", function(){
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    roomSend({ type: "draw-clear", mid: clientId + "-clear-" + Date.now() });
    say("انمسح الرسم من على الشاشة — عندك وعند زملائك.");
  });

  /* ---------- simulate teammate pointer ---------- */
  function simulateMate(){
    if (simRunning) return;
    simRunning = true;
    var path = [
      {x:.18, y:.30, wait:500}, {x:.45, y:.22, wait:1100, ping:true},
      {x:.68, y:.48, wait:1100}, {x:.52, y:.68, wait:1000, ping:true},
      {x:.30, y:.55, wait:1100}, {x:.78, y:.28, wait:1000, ping:true},
      {x:.50, y:.45, wait:900}
    ];
    matePtr.style.transition = "left 1s ease, top 1s ease";
    matePtr.style.left = (path[0].x*100) + "%"; matePtr.style.top = (path[0].y*100) + "%";
    matePtr.classList.add("show");
    showTag("محاكاة: هكذا يظهر مؤشر زميلك");
    say("<strong>محاكاة محلية فقط:</strong> المؤشر الأزرق يعرض شكل مؤشر زميل — هاي تجربة توضيحية داخل صفحتك، مو زميل حقيقي. مؤشر زميل حقيقي يصلك عبر قناة الغرفة (خادم الشركة) ويظهر باسمه ولونه.");
    var i = 0;
    function step(){
      if (i >= path.length){
        setTimeout(function(){ matePtr.classList.remove("show"); simRunning = false; }, 700);
        return;
      }
      var p = path[i++];
      matePtr.style.left = (p.x*100) + "%"; matePtr.style.top = (p.y*100) + "%";
      if (p.ping) setTimeout(function(){ spawnPing(p.x, p.y, "blue"); }, 850);
      setTimeout(step, p.wait);
    }
    setTimeout(step, 350);
  }
  $("simBtn").addEventListener("click", simulateMate);
  $("emptySimBtn").addEventListener("click", simulateMate);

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
    if (controlActive){ say("أنت تتحكم أصلًا — مؤشرك يظهر عند زميلك بعلامة «يتحكم». أوقفه من زر «إيقاف التحكم فورًا»."); return; }
    var target = firstPeerId();
    if (!target){ say("لا يوجد مشارك آخر في الغرفة بعد — ادعُ زميلك بنفس الرمز أولًا."); return; }
    controlTarget = target;
    roomSend({ type: "control-request", to: target });
    say("أرسلت طلب تحكم إلى " + esc((peers[target] && peers[target].name) || "زميلك") + " — بانتظار موافقته من نافذة التأكيد عنده.");
  });
  $("denyBtn").addEventListener("click", function(){
    $("dialogBack").classList.remove("show");
    if (controlRequestFrom) roomSend({ type: "control-response", approved: false, to: controlRequestFrom });
    controlRequestFrom = "";
    say("انرفض طلب التحكم. المؤشر المباشر والرسم يشتغلون بدون أي صلاحية تحكم — آمن وكافٍ لأغلب الشغل.");
  });
  $("grantBtn").addEventListener("click", function(){
    $("dialogBack").classList.remove("show");
    var grantedTo = controlRequestFrom;
    controlRequestFrom = "";
    controlGranted = true; controlGrantedTo = grantedTo;
    if (grantedTo) roomSend({ type: "control-response", approved: true, to: grantedTo });
    var ps = $("permState");
    ps.classList.add("granted");
    ps.innerHTML = "<strong>سمحت بالتحكم داخل المتصفح.</strong> مؤشر زميلك يظهر عندك بعلامة «يتحكم» ونقراته تظهر وميض على شاشتك. تقدر توقفه فورًا بأي لحظة من الزر تحت.";
    $("revokeBtn").disabled = false;
    renderPeers();
    showTag("تم منح التحكم — مؤشر زميلك مسيطر الآن");
    say("<strong>انمنح التحكم.</strong> زميلك يقدر يأشّر وينقّر داخل المتصفح فقط — ماوس نظام التشغيل ما يتحرك، وهذا يحتاج تطبيق سطح مكتب (مرحلة ثانية).");
  });
  $("revokeBtn").addEventListener("click", function(){
    if (controlGrantedTo) roomSend({ type: "control-stop", to: controlGrantedTo });
    if (controlTarget) roomSend({ type: "control-stop", to: controlTarget });
    controlGranted = false; controlGrantedTo = "";
    controlActive = false; controlTarget = "";
    ghostPtr.classList.remove("show");
    var ps = $("permState");
    ps.classList.remove("granted");
    ps.textContent = "التحكم غير مفعّل. أي شخص يطلب التحكم، ما يقدر يحرّك ماوسك إلا بعد ما توافق أنت من نافذة تأكيد.";
    $("revokeBtn").disabled = true;
    renderPeers();
    say("انوقف التحكم فورًا ورجعت السيطرة الكاملة إلك.");
  });

  /* ---------- end / leave ---------- */
  function stopAllMedia(){
    stopShare();
    if (camStream){ camStream.getTracks().forEach(function(t){ t.stop(); }); camStream = null; camVideo.srcObject = null; $("camBtnLabel").textContent = "الكاميرا"; $("camBtn").classList.remove("active"); $("camBtn").classList.add("off"); }
    if (micStream){ micStream.getTracks().forEach(function(t){ t.stop(); }); micStream = null; }
    micOn = false; $("micBtnLabel").textContent = "المايك"; $("micBtn").classList.remove("active"); $("micBtn").classList.add("off");
    if (pointerOn) setPointer(false);
    if (drawOn){ drawOn = false; canvas.classList.remove("on"); $("drawBtn").classList.remove("active-gold"); }
    if (controlGranted || controlActive) $("revokeBtn").click();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    hideMediaAlert();
    updateMediaState();
  }
  $("endBtn").addEventListener("click", function(){
    leaveRoom();
    $("createRoomBtn").textContent = "+ إنشاء غرفة جديدة برمز خاص";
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
})();
