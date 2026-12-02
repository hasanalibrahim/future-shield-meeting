/**
 * Future Shield Meeting — client (vanilla JS, no framework)
 * WebRTC peer-to-peer media + DataChannel for pointer/draw/chat/control.
 * Signaling via WebSocket (/ws). Server relays signaling + a fallback for
 * pointer/draw/chat when the DataChannel is not open yet.
 */
'use strict';

const $ = (id) => document.getElementById(id);
const stage = $('stage');
const drawCanvas = $('drawCanvas');
const ctx = drawCanvas.getContext('2d');

const state = {
  name: '', email: '', room: '', myId: '', myColor: '#38bdf8',
  ws: null, iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
  turnConfigured: false,
  pcs: new Map(),           // peerId -> RTCPeerConnection
  dcs: new Map(),           // peerId -> RTCDataChannel
  peers: new Map(),         // peerId -> {id,name,email,color}
  localCam: null, screen: null,
  sharing: false, camOn: false, micOn: false,
  pointerOn: true, drawing: false, isDrawing: false, lastDraw: null,
  controlTarget: null,      // peer I asked for control
  controlActive: false,     // I have approved control over someone
  controlGrantedTo: null,   // peer I granted control to
  controlRequestFrom: null,
  seenIds: new Set(),
  joinedAt: Date.now(),
};

let lastPointerSent = 0;
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

// ---------- helpers ----------
function showError(msg) { const el = $('entryError'); el.textContent = msg; el.classList.remove('hidden'); }
function toast(msg) { addChat(null, 'النظام', msg); }
function validEmail(e) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e); }
function genRoomCode() { return 'FS-' + String(Math.floor(100000 + Math.random() * 900000)); }
function wsUrl() { const p = location.protocol === 'https:' ? 'wss:' : 'ws:'; return `${p}//${location.host}/ws`; }

// ---------- entry ----------
let mode = 'create';
$('tabCreate').onclick = () => { mode = 'create'; $('tabCreate').classList.add('active'); $('tabJoin').classList.remove('active'); $('joinFields').classList.add('hidden'); $('enterBtn').textContent = 'إنشاء الغرفة والدخول'; };
$('tabJoin').onclick = () => { mode = 'join'; $('tabJoin').classList.add('active'); $('tabCreate').classList.remove('active'); $('joinFields').classList.remove('hidden'); $('enterBtn').textContent = 'الدخول إلى الغرفة'; };

// Pre-fill room from link ?room=FS-123456
const params = new URLSearchParams(location.search);
if (params.get('room')) { $('tabJoin').click(); $('roomInput').value = params.get('room').toUpperCase(); }

$('enterBtn').onclick = async () => {
  const name = $('nameInput').value.trim();
  const email = $('emailInput').value.trim();
  if (name.length < 2) return showError('اكتب اسمك الكامل من فضلك.');
  if (!validEmail(email)) return showError('اكتب إيميلاً صحيحاً، مثال: name@company.com');
  let room = mode === 'create' ? genRoomCode() : $('roomInput').value.trim().toUpperCase();
  if (!room) return showError('اكتب رمز الغرفة، مثال: FS-123456');
  if (!/^FS-\d{6}$/.test(room) && mode === 'join') return showError('رمز الغرفة بصيغة FS-123456');
  state.name = name; state.email = email; state.room = room;
  $('enterBtn').disabled = true; $('enterBtn').textContent = 'جارٍ الدخول…';
  try {
    const cfg = await fetch('/api/config').then(r => r.json());
    state.iceServers = cfg.iceServers || state.iceServers;
    state.turnConfigured = !!cfg.turnConfigured;
  } catch { /* STUN default is fine */ }
  connectWS();
};

function connectWS() {
  const ws = new WebSocket(wsUrl());
  state.ws = ws;
  ws.onopen = () => ws.send(JSON.stringify({ type: 'join', room: state.room, name: state.name, email: state.email }));
  ws.onmessage = (ev) => { try { handleSignal(JSON.parse(ev.data)); } catch (e) { console.error(e); } };
  ws.onerror = () => showError('تعذّر الاتصال بسيرفر الاجتماع. تأكد أن السيرفر يعمل وأعد المحاولة.');
  ws.onclose = () => { if (!$('roomScreen').classList.contains('hidden')) setConn('انقطع الاتصال — أعد تحميل الصفحة'); };
}

function setConn(t) { $('connLabel').textContent = t; }

// ---------- signaling ----------
async function handleSignal(msg) {
  if (msg.type === 'joined') {
    state.myId = msg.id; state.myColor = msg.color || state.myColor;
    $('entryScreen').classList.add('hidden');
    $('roomScreen').classList.remove('hidden');
    $('roomCodeLabel').textContent = state.room;
    $('selfNameTag').textContent = state.name + ' (أنت)';
    history.replaceState(null, '', `?room=${encodeURIComponent(state.room)}`);
    setConn(state.turnConfigured ? 'متصل (STUN + TURN)' : 'متصل (STUN فقط)');
    resizeCanvas();
    startTimer();
    // Initiate a peer connection to every peer already in the room
    for (const p of (msg.peers || [])) { addPeer(p); await createPC(p.id, true); }
    renderParticipants();
    return;
  }
  if (msg.type === 'peer-joined') { addPeer(msg.peer); renderParticipants(); toast(`انضم ${msg.peer.name} إلى الغرفة`); return; }
  if (msg.type === 'peer-left') {
    state.peers.delete(msg.id); closePC(msg.id); removePointer(msg.id); renderParticipants(); toast(`غادر ${msg.name || 'مشارك'} الغرفة`);
    if (state.peers.size === 0) { $('remoteVideo').srcObject = null; $('stagePlaceholder').classList.remove('hidden'); }
    return;
  }
  if (msg.type === 'offer' && msg.from) { const pc = await createPC(msg.from, false); await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp)); const ans = await pc.createAnswer(); await pc.setLocalDescription(ans); sendSignal({ type: 'answer', to: msg.from, sdp: ans }); return; }
  if (msg.type === 'answer' && msg.from) { const pc = state.pcs.get(msg.from); if (pc) await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp)); return; }
  if (msg.type === 'ice-candidate' && msg.from) { const pc = state.pcs.get(msg.from); if (pc && msg.candidate) { try { await pc.addIceCandidate(new RTCIceCandidate(msg.candidate)); } catch {} } return; }
  // Broadcast fallback (pointer/draw/chat/control/screen-state) via WS
  if (msg.from && msg.from !== state.myId) handleDataMessage(msg, 'ws');
}

function sendSignal(obj) { if (state.ws && state.ws.readyState === 1) state.ws.send(JSON.stringify(obj)); }
function addPeer(p) { if (p && p.id && p.id !== state.myId) state.peers.set(p.id, p); }

// ---------- WebRTC ----------
async function createPC(peerId, initiator) {
  if (state.pcs.has(peerId)) return state.pcs.get(peerId);
  const pc = new RTCPeerConnection({ iceServers: state.iceServers });
  state.pcs.set(peerId, pc);
  // Add my current tracks (camera / screen)
  for (const s of [state.localCam, state.screen]) if (s) s.getTracks().forEach(t => pc.addTrack(t, s));
  pc.onicecandidate = (e) => { if (e.candidate) sendSignal({ type: 'ice-candidate', to: peerId, candidate: e.candidate }); };
  pc.ontrack = (e) => {
    const stream = e.streams[0];
    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      $('remoteVideo').srcObject = stream;
      $('stagePlaceholder').classList.add('hidden');
    }
    if (e.track.kind === 'audio') { const a = new Audio(); a.srcObject = stream; a.autoplay = true; a.play().catch(() => {}); }
  };
  pc.onconnectionstatechange = () => setConn(pc.connectionState === 'connected' ? 'متصل ✓' : pc.connectionState);
  if (initiator) {
    const dc = pc.createDataChannel('fs');
    setupDC(peerId, dc);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    sendSignal({ type: 'offer', to: peerId, sdp: offer });
  } else {
    pc.ondatachannel = (e) => setupDC(peerId, e.channel);
  }
  return pc;
}

function closePC(peerId) { const pc = state.pcs.get(peerId); if (pc) pc.close(); state.pcs.delete(peerId); state.dcs.delete(peerId); }

function setupDC(peerId, dc) {
  state.dcs.set(peerId, dc);
  dc.onopen = () => setConn('متصل ✓ (قناة مباشرة)');
  dc.onmessage = (ev) => { try { handleDataMessage(JSON.parse(ev.data), 'dc'); } catch {} };
}

// Send to all peers: DataChannel first, WS fallback if DC not open
function broadcastData(obj) {
  obj.id = obj.id || uid();
  obj.from = state.myId; obj.fromName = state.name;
  const data = JSON.stringify(obj);
  for (const peerId of state.peers.keys()) {
    const dc = state.dcs.get(peerId);
    if (dc && dc.readyState === 'open') dc.send(data);
    else sendSignal(obj);
  }
  // If alone in the room, still echo locally for chat/draw feedback is handled by caller.
}
function sendTo(peerId, obj) {
  obj.id = obj.id || uid(); obj.from = state.myId; obj.fromName = state.name;
  const dc = state.dcs.get(peerId);
  if (dc && dc.readyState === 'open') dc.send(JSON.stringify(obj));
  else sendSignal({ ...obj, to: peerId });
}

// ---------- Data messages (pointer / draw / chat / control) ----------
function handleDataMessage(msg, via) {
  if (!msg || !msg.id || state.seenIds.has(msg.id)) return;
  state.seenIds.add(msg.id);
  if (state.seenIds.size > 2000) state.seenIds.clear();
  const peer = state.peers.get(msg.from) || { name: msg.fromName || 'زميل', color: '#38bdf8' };
  if (msg.kind === 'pointer') showPointer(msg.from, peer, msg.x, msg.y, msg.controlling);
  else if (msg.kind === 'pointer-click') showClick(msg.x, msg.y, peer);
  else if (msg.kind === 'draw') drawSegment(msg.from2, msg.to, peer.color);
  else if (msg.kind === 'draw-clear') ctx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
  else if (msg.kind === 'chat') addChat(peer, peer.name, msg.text);
  else if (msg.kind === 'control-request') onControlRequest(msg.from, peer);
  else if (msg.kind === 'control-response') onControlResponse(msg);
  else if (msg.kind === 'control-stop') onControlStop(msg.from);
  else if (msg.kind === 'screen-state' && msg.sharing === false) { /* peer stopped sharing; keep stage */ }
}

// ---------- Participants / chat ----------
function renderParticipants() {
  const ul = $('participantsList'); ul.innerHTML = '';
  const all = [{ id: state.myId, name: state.name + ' (أنت)', email: state.email, color: state.myColor }, ...state.peers.values()];
  $('countLabel').textContent = String(all.length);
  for (const p of all) {
    const li = document.createElement('li');
    const av = document.createElement('span'); av.className = 'avatar'; av.style.background = p.color; av.textContent = (p.name || '?').trim().charAt(0);
    const t = document.createElement('span'); t.textContent = p.name + (p.id === state.myId ? '' : '') ;
    const tag = document.createElement('span'); tag.style.cssText = 'color:var(--muted);font-size:12px';
    tag.textContent = p.id === state.myId ? 'أنت' : (state.controlGrantedTo === p.id ? '· يتحكم بالمؤشر' : '');
    li.append(av, t, tag); ul.appendChild(li);
  }
}
function addChat(peer, name, text) {
  const log = $('chatLog'); const div = document.createElement('div'); div.className = 'chat-msg';
  const time = new Date().toLocaleTimeString('ar', { hour: '2-digit', minute: '2-digit' });
  div.innerHTML = `<b></b> <span class="time">${time}</span><br>`;
  div.querySelector('b').textContent = name;
  div.appendChild(document.createTextNode(text));
  log.appendChild(div); log.scrollTop = log.scrollHeight;
}
$('chatForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('chatInput').value.trim(); if (!text) return;
  addChat(null, state.name + ' (أنت)', text);
  broadcastData({ kind: 'chat', text });
  $('chatInput').value = '';
});

// ---------- Pointer ----------
const pointers = new Map();
function showPointer(peerId, peer, x, y, controlling) {
  let el = pointers.get(peerId);
  if (!el) {
    el = document.createElement('div'); el.className = 'remote-pointer';
    el.innerHTML = `<span class="cursor">➤</span><span class="tag"></span>`;
    $('pointerLayer').appendChild(el); pointers.set(peerId, el);
  }
  el.querySelector('.tag').textContent = peer.name + (controlling ? ' · يتحكم' : '');
  el.querySelector('.tag').style.color = peer.color;
  el.style.left = (x * 100) + '%'; el.style.top = (y * 100) + '%';
  el.style.opacity = '1';
  clearTimeout(el._t); el._t = setTimeout(() => { el.style.opacity = '0.25'; }, 4000);
}
function removePointer(peerId) { const el = pointers.get(peerId); if (el) el.remove(); pointers.delete(peerId); }
function showClick(x, y, peer) {
  const r = document.createElement('div'); r.className = 'click-ripple';
  r.style.left = (x * 100) + '%'; r.style.top = (y * 100) + '%'; r.style.borderColor = peer.color || '#fff';
  $('pointerLayer').appendChild(r); setTimeout(() => r.remove(), 750);
}

stage.addEventListener('mousemove', (e) => {
  if (!state.pointerOn) return;
  const now = Date.now(); if (now - lastPointerSent < 50) return; lastPointerSent = now;
  const rect = stage.getBoundingClientRect();
  broadcastData({ kind: 'pointer', x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height, controlling: state.controlActive });
});
stage.addEventListener('click', (e) => {
  if (drawCanvas.classList.contains('drawing')) return;
  const rect = stage.getBoundingClientRect();
  broadcastData({ kind: 'pointer-click', x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height });
});
$('pointerBtn').onclick = () => {
  state.pointerOn = !state.pointerOn;
  $('pointerBtn').classList.toggle('on', state.pointerOn);
  $('pointerBtn').textContent = state.pointerOn ? '👆 المؤشر: مفعّل' : '👆 المؤشر: متوقف';
};

// ---------- Drawing ----------
function resizeCanvas() { const r = stage.getBoundingClientRect(); drawCanvas.width = r.width; drawCanvas.height = r.height; }
window.addEventListener('resize', resizeCanvas);
function drawSegment(from, to, color) {
  if (!from || !to) return;
  ctx.strokeStyle = color || '#f59e0b'; ctx.lineWidth = 3; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(from.x * drawCanvas.width, from.y * drawCanvas.height); ctx.lineTo(to.x * drawCanvas.width, to.y * drawCanvas.height); ctx.stroke();
}
function stagePos(e) { const r = stage.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }; }
drawCanvas.addEventListener('mousedown', (e) => { if (!state.drawing) return; state.isDrawing = true; state.lastDraw = stagePos(e); });
window.addEventListener('mouseup', () => { state.isDrawing = false; state.lastDraw = null; });
drawCanvas.addEventListener('mousemove', (e) => {
  if (!state.isDrawing || !state.lastDraw) return;
  const p = stagePos(e); drawSegment(state.lastDraw, p, state.myColor);
  broadcastData({ kind: 'draw', from2: state.lastDraw, to: p });
  state.lastDraw = p;
});
$('drawBtn').onclick = () => {
  state.drawing = !state.drawing;
  drawCanvas.classList.toggle('drawing', state.drawing);
  $('drawBtn').classList.toggle('on', state.drawing);
  $('drawBtn').textContent = state.drawing ? '✏️ الرسم: مفعّل' : '✏️ الرسم';
};
$('clearDrawBtn').onclick = () => { ctx.clearRect(0, 0, drawCanvas.width, drawCanvas.height); broadcastData({ kind: 'draw-clear' }); };

// ---------- Screen share / camera / mic ----------
$('shareBtn').onclick = async () => {
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    state.screen = stream; state.sharing = true;
    $('remoteVideo').srcObject = stream; $('stagePlaceholder').classList.add('hidden');
    $('shareBtn').classList.add('hidden'); $('stopShareBtn').classList.remove('hidden');
    for (const pc of state.pcs.values()) {
      const sender = pc.getSenders().find(s => s.track && s.track.kind === 'video');
      const track = stream.getVideoTracks()[0];
      if (sender) await sender.replaceTrack(track); else pc.addTrack(track, stream);
    }
    stream.getVideoTracks()[0].onended = stopSharing;
    broadcastData({ kind: 'screen-state', sharing: true });
  } catch (err) { alert('لم تتم مشاركة الشاشة: ' + (err && err.name === 'NotAllowedError' ? 'رفضت الإذن من المتصفح.' : 'تأكد أنك على HTTPS أو localhost وأن المتصفح يدعم مشاركة الشاشة.')); }
};
function stopSharing() {
  if (state.screen) state.screen.getTracks().forEach(t => t.stop());
  state.screen = null; state.sharing = false;
  $('shareBtn').classList.remove('hidden'); $('stopShareBtn').classList.add('hidden');
  if (state.peers.size === 0) $('stagePlaceholder').classList.remove('hidden');
  broadcastData({ kind: 'screen-state', sharing: false });
}
$('stopShareBtn').onclick = stopSharing;

$('camBtn').onclick = async () => {
  try {
    if (!state.localCam) {
      state.localCam = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      $('localVideo').srcObject = state.localCam; $('selfView').classList.remove('hidden');
      for (const pc of state.pcs.values()) state.localCam.getTracks().forEach(t => pc.addTrack(t, state.localCam));
    }
    state.camOn = !state.camOn;
    state.localCam.getVideoTracks().forEach(t => t.enabled = state.camOn);
    $('camBtn').classList.toggle('on', state.camOn);
    $('camBtn').textContent = state.camOn ? '📷 الكاميرا: تعمل' : '📷 الكاميرا';
  } catch { alert('تعذّر تشغيل الكاميرا — اسمح للمتصفح بالوصول للكاميرا والمايك.'); }
};
$('micBtn').onclick = () => {
  if (!state.localCam) { alert('شغّل الكاميرا أولاً لتفعيل المايك (نفس الإذن).'); return; }
  state.micOn = !state.micOn;
  state.localCam.getAudioTracks().forEach(t => t.enabled = state.micOn);
  $('micBtn').classList.toggle('on', state.micOn);
  $('micBtn').textContent = state.micOn ? '🎙️ المايك: يعمل' : '🎙️ المايك';
};

// ---------- Control request (in-browser pointer control) ----------
$('controlBtn').onclick = () => {
  // Ask the screen sharer first; otherwise the first other peer.
  const target = [...state.peers.keys()][0];
  if (!target) { alert('لا يوجد مشارك آخر في الغرفة بعد.'); return; }
  state.controlTarget = target;
  sendTo(target, { kind: 'control-request' });
  $('controlBtn').disabled = true; $('controlBtn').textContent = '⏳ بانتظار الموافقة…';
  toast('أرسلت طلب تحكم — بانتظار موافقة صاحب الشاشة.');
};
function onControlRequest(fromId, peer) {
  state.controlRequestFrom = fromId;
  $('controlModalText').textContent = `${peer.name} يطلب التحكم بمؤشر الشاشة المشاركة. إذا وافقت، مؤشره يظهر كمؤشر مسيطر ونقراته تظهر علامات على شاشتك. تقدر توقفه فوراً بأي لحظة.`;
  $('controlModal').classList.remove('hidden');
}
$('controlApprove').onclick = () => {
  $('controlModal').classList.add('hidden');
  state.controlGrantedTo = state.controlRequestFrom;
  sendTo(state.controlRequestFrom, { kind: 'control-response', approved: true });
  $('stopControlBtn').classList.remove('hidden');
  renderParticipants(); toast('وافقت على التحكم — تقدر توقفه فوراً بأي لحظة.');
};
$('controlDeny').onclick = () => {
  $('controlModal').classList.add('hidden');
  sendTo(state.controlRequestFrom, { kind: 'control-response', approved: false });
  state.controlRequestFrom = null;
};
function onControlResponse(msg) {
  $('controlBtn').disabled = false;
  if (msg.approved) {
    state.controlActive = true;
    $('controlBtn').textContent = '🖱️ تتحكم الآن بالمؤشر';
    $('stopControlBtn').classList.remove('hidden');
    toast('تمت الموافقة — مؤشرك الآن هو المؤشر المسيطر داخل المتصفح. للإيقاف اضغط «إيقاف التحكم فوراً».');
  } else {
    $('controlBtn').textContent = '🖱️ طلب التحكم';
    toast('تم رفض طلب التحكم.');
  }
}
function onControlStop(fromId) {
  if (state.controlGrantedTo === fromId) { state.controlGrantedTo = null; $('stopControlBtn').classList.add('hidden'); renderParticipants(); }
  if (state.controlActive) { state.controlActive = false; $('controlBtn').textContent = '🖱️ طلب التحكم'; $('stopControlBtn').classList.add('hidden'); }
}
$('stopControlBtn').onclick = () => {
  // Stop from either side, instantly, and tell the other side.
  if (state.controlGrantedTo) sendTo(state.controlGrantedTo, { kind: 'control-stop' });
  if (state.controlTarget) sendTo(state.controlTarget, { kind: 'control-stop' });
  broadcastData({ kind: 'control-stop' });
  state.controlActive = false; state.controlGrantedTo = null; state.controlTarget = null;
  $('stopControlBtn').classList.add('hidden');
  $('controlBtn').disabled = false; $('controlBtn').textContent = '🖱️ طلب التحكم';
  renderParticipants(); toast('تم إيقاف التحكم فوراً.');
};

// ---------- Room utils ----------
$('copyLinkBtn').onclick = async () => {
  const url = `${location.origin}${location.pathname}?room=${encodeURIComponent(state.room)}`;
  try { await navigator.clipboard.writeText(url); $('copyLinkBtn').textContent = '✅ تم النسخ'; setTimeout(() => $('copyLinkBtn').textContent = '🔗 نسخ رابط الغرفة', 2000); }
  catch { prompt('انسخ رابط الغرفة:', url); }
};
$('leaveBtn').onclick = () => location.href = location.pathname;

function startTimer() {
  setInterval(() => {
    const s = Math.floor((Date.now() - state.joinedAt) / 1000);
    const h = String(Math.floor(s / 3600)).padStart(2, '0'), m = String(Math.floor(s % 3600 / 60)).padStart(2, '0'), sec = String(s % 60).padStart(2, '0');
    $('timerLabel').textContent = `${h}:${m}:${sec}`;
  }, 1000);
}
