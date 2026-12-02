/**
 * Future Shield Meeting — client (vanilla JS, no framework)
 * FS-RENEGOTIATION-FIX-2026-12-01
 * WebRTC peer-to-peer media + DataChannel for pointer/draw/chat/control.
 * Signaling via WebSocket (/ws). Server relays signaling + a fallback for
 * pointer/draw/chat when the DataChannel is not open yet.
 *
 * Fixed Dec 2026 (renegotiation): tracks added AFTER a peer connection is
 * already connected (camera / mic / screen started after joining) used to
 * never reach the remote peer, because addTrack() was called with no
 * onnegotiationneeded handler and no new offer. Now every addTrack /
 * removeTrack triggers renegotiation (initiator creates a new offer, the
 * other side asks for one), camera and screen are separate senders and
 * separate remote streams, so both can be shown at once.
 */
'use strict';

const $ = (id) => document.getElementById(id);
const stage = $('stage');
const drawCanvas = $('drawCanvas');
const ctx = drawCanvas.getContext('2d');
const remoteVideoEl = $('remoteVideo');

// Black-screen guard (Dec 2026 update): the receiver used to show a silent
// black stage when a video track arrived but never actually played (ended /
// replaced track, or an audio-only stream overwriting remoteVideo). The
// placeholder must disappear ONLY when video is really playing
// (videoWidth > 0 / 'playing' event). Otherwise show a clear diagnosis.
let stagePlaying = false;
let stageWatchdog = null;
if (remoteVideoEl) {
  remoteVideoEl.addEventListener('playing', () => { stagePlaying = true; $('stagePlaceholder').classList.add('hidden'); updateMediaStatus(); });
  remoteVideoEl.addEventListener('loadedmetadata', () => { if (remoteVideoEl.videoWidth > 0) { stagePlaying = true; $('stagePlaceholder').classList.add('hidden'); } });
  remoteVideoEl.addEventListener('emptied', () => { stagePlaying = false; });
  remoteVideoEl.addEventListener('pause', () => { /* a paused remote track is not "playing" — re-check */ if (remoteVideoEl.srcObject) stagePlaying = false; });
}
function setStagePlaceholder(text) {
  const t = $('stagePlaceholderText');
  if (t && text) t.innerHTML = text;
  $('stagePlaceholder').classList.remove('hidden');
}
// ---------- Pointer / draw coordinates: video-content fractions ----------
// The stage video uses object-fit: contain, so it has letterbox bars and its
// displayed size differs from the stage size (plus the page is RTL).
// Pointer/draw/click positions are therefore sent as fractions of the
// DISPLAYED VIDEO CONTENT itself (computed from the video element's
// getBoundingClientRect + its intrinsic size), never as fractions of the
// stage. The receiver maps those fractions back onto ITS displayed video
// rect the same way, so (0,0) and (1,1) land on the same corners whatever
// the window size. getBoundingClientRect is physical, so RTL cannot flip it.
function contentRectOf(videoEl) {
  const r = videoEl.getBoundingClientRect();
  const vw = videoEl.videoWidth, vh = videoEl.videoHeight;
  if (!vw || !vh || !videoEl.srcObject) return { left: r.left, top: r.top, width: r.width, height: r.height };
  const scale = Math.min(r.width / vw, r.height / vh);
  const dw = vw * scale, dh = vh * scale;
  return { left: r.left + (r.width - dw) / 2, top: r.top + (r.height - dh) / 2, width: dw, height: dh };
}
function pointerContentRect() {
  if (remoteVideoEl && remoteVideoEl.srcObject && remoteVideoEl.videoWidth > 0) return contentRectOf(remoteVideoEl);
  const r = stage.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}
function clientToVideoFrac(clientX, clientY) {
  const c = pointerContentRect();
  return { x: Math.min(1, Math.max(0, (clientX - c.left) / c.width)), y: Math.min(1, Math.max(0, (clientY - c.top) / c.height)) };
}
function videoFracToStagePct(x, y) {
  const s = stage.getBoundingClientRect();
  const c = pointerContentRect();
  return { left: ((c.left - s.left + x * c.width) / s.width) * 100, top: ((c.top - s.top + y * c.height) / s.height) * 100 };
}
function stageFracToVideoFrac(p) {
  if (!remoteVideoEl.srcObject || !remoteVideoEl.videoWidth) return p;
  const s = stage.getBoundingClientRect();
  const c = pointerContentRect();
  return { x: Math.min(1, Math.max(0, (p.x * s.width - (c.left - s.left)) / c.width)), y: Math.min(1, Math.max(0, (p.y * s.height - (c.top - s.top)) / c.height)) };
}

function checkStageVideo() {
  // Called ~2s after a stream is attached: if it is still black, diagnose.
  clearTimeout(stageWatchdog);
  stageWatchdog = setTimeout(() => {
    const stream = pickStageStream();
    if (!stream) return;
    const live = liveVideoTracks(stream).length > 0;
    const playing = remoteVideoEl && remoteVideoEl.videoWidth > 0 && !remoteVideoEl.paused && remoteVideoEl.readyState >= 2;
    if (live && !playing) {
      stagePlaying = false;
      setStagePlaceholder('<b>⚠️ وصلت المشاركة لكن الفيديو أسود</b><br>المسار (track) وصل لكنه متوقف أو لم يبدأ التشغيل بعد. جرّب: إيقاف المشاركة وإعادة تشغيلها من الطرف المشارك، وتأكد أنه لم يغلق النافذة/الشاشة المشاركة، وأن الكاميرا/الشاشة ما زالت مفعّلة عنده.');
      updateMediaStatus();
    }
  }, 2000);
}

const state = {
  name: '', email: '', room: '', myId: '', myColor: '#38bdf8',
  ws: null, iceServers: [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }],
  turnConfigured: false,
  pcs: new Map(),           // peerId -> RTCPeerConnection
  initiators: new Map(),    // peerId -> bool (I create offers for this PC)
  dcs: new Map(),           // peerId -> RTCDataChannel
  peers: new Map(),         // peerId -> {id,name,email,color}
  remote: new Map(),        // peerId -> {camStream,screenStream,audioStream,audioEl,camOn,screenSharing,connectionState}
  trackInfo: new Map(),     // trackId -> 'camera' | 'screen' | 'audio'
  localCam: null, localMic: null, screen: null,
  sharing: false, camOn: false, micOn: false,
  pointerOn: true, drawing: false, isDrawing: false, lastDraw: null,
  controlTarget: null,
  controlActive: false,
  controlGrantedTo: null,
  controlRequestFrom: null,
  seenIds: new Set(),
  joinedAt: Date.now(),
};

let lastPointerSent = 0;
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

// ---------- helpers ----------
function showError(msg) { const el = $('entryError'); el.textContent = msg; el.classList.remove('hidden'); }
// Zoom-style toolbar buttons are icon + label spans; update the label only
// so the icon is never wiped out by textContent.
function setToolLabel(btn, text) { const lb = btn.querySelector('.lb'); const clean = String(text || '').replace(/^[^\p{L}\p{N}]+/u, '').trim(); if (lb) lb.textContent = clean; else btn.textContent = text; }
function toast(msg) { addChat(null, 'النظام', msg); }
function validEmail(e) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e); }
function genRoomCode() { return 'FS-' + String(Math.floor(100000 + Math.random() * 900000)); }
function wsUrl() { const p = location.protocol === 'https:' ? 'wss:' : 'ws:'; return `${p}//${location.host}/ws`; }
function peerName(id) { const p = state.peers.get(id); return p ? p.name : 'زميل'; }

// ---------- entry ----------
let mode = 'create';
$('tabCreate').onclick = () => { mode = 'create'; $('tabCreate').classList.add('active'); $('tabJoin').classList.remove('active'); $('joinFields').classList.add('hidden'); $('enterBtn').textContent = 'إنشاء الغرفة والدخول'; };
$('tabJoin').onclick = () => { mode = 'join'; $('tabJoin').classList.add('active'); $('tabCreate').classList.remove('active'); $('joinFields').classList.remove('hidden'); $('enterBtn').textContent = 'الدخول إلى الغرفة'; };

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
  if (!msg) return;
  if (msg.type === 'joined') {
    state.myId = msg.id; state.myColor = msg.color || state.myColor;
    $('entryScreen').classList.add('hidden');
    $('roomScreen').classList.remove('hidden');
    $('roomCodeLabel').textContent = state.room;
    $('selfNameTag').textContent = state.name + ' (أنت)';
    const myAv = $('myAvatar'); if (myAv) { myAv.textContent = (state.name || '?').trim().charAt(0); myAv.style.background = state.myColor; }
    const myPn = $('myProfileName'); if (myPn) myPn.textContent = state.name;
    history.replaceState(null, '', `?room=${encodeURIComponent(state.room)}`);
    setConn(state.turnConfigured ? 'متصل (STUN + TURN)' : 'متصل (STUN فقط)');
    resizeCanvas();
    startTimer();
    for (const p of (msg.peers || [])) { addPeer(p); await createPC(p.id, true); }
    renderParticipants(); updateMediaUI();
    return;
  }
  if (msg.type === 'peer-joined') { addPeer(msg.peer); renderParticipants(); updateMediaUI(); toast(`انضم ${msg.peer.name} إلى الغرفة`); return; }
  if (msg.type === 'peer-left') {
    state.peers.delete(msg.id); closePC(msg.id); removePointer(msg.id); renderParticipants(); updateMediaUI(); toast(`غادر ${msg.name || 'مشارك'} الغرفة`);
    return;
  }
  if (msg.type === 'offer' && msg.from) {
    const pc = await createPC(msg.from, false);
    // Glare guard: if I already have a pending local offer, ignore the
    // incoming offer instead of crashing (the later joiner initiates, so
    // this should be rare).
    if (pc.signalingState !== 'stable') {
      if (state.initiators.get(msg.from)) { console.warn('Ignoring glare offer from', msg.from); return; }
      try { await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp)); } catch (e) { console.error('setRemoteDescription (offer) failed', e); return; }
    } else {
      try { await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp)); } catch (e) { console.error('setRemoteDescription (offer) failed', e); return; }
    }
    try {
      const ans = await pc.createAnswer();
      await pc.setLocalDescription(ans);
      sendSignal({ type: 'answer', to: msg.from, sdp: ans });
    } catch (e) { console.error('createAnswer failed', e); }
    return;
  }
  if (msg.type === 'answer' && msg.from) {
    const pc = state.pcs.get(msg.from);
    if (pc && pc.signalingState === 'have-local-offer') {
      try { await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp)); } catch (e) { console.error('setRemoteDescription (answer) failed', e); }
    }
    return;
  }
  if (msg.type === 'ice-candidate' && msg.from) { const pc = state.pcs.get(msg.from); if (pc && msg.candidate) { try { await pc.addIceCandidate(new RTCIceCandidate(msg.candidate)); } catch {} } return; }
  // Broadcast fallback (pointer/draw/chat/control/track-info/renegotiate) via WS
  if (msg.from && msg.from !== state.myId) handleDataMessage(msg, 'ws');
}

function sendSignal(obj) { if (state.ws && state.ws.readyState === 1) state.ws.send(JSON.stringify(obj)); }
function addPeer(p) { if (p && p.id && p.id !== state.myId) state.peers.set(p.id, p); }

// ---------- remote peer media state ----------
function getRemote(peerId) {
  let r = state.remote.get(peerId);
  if (!r) {
    r = { camStream: new MediaStream(), screenStream: new MediaStream(), audioStream: new MediaStream(), audioEl: null, camOn: false, screenSharing: false, connectionState: 'new' };
    state.remote.set(peerId, r);
  }
  return r;
}
function classifyTrack(track) {
  const known = state.trackInfo.get(track.id);
  if (known === 'screen' || known === 'camera') return known;
  if (/screen|display|window|monitor|شاشة/i.test(track.label || '')) return 'screen';
  return 'camera';
}
function liveVideoTracks(stream) { return stream ? stream.getVideoTracks().filter(t => t.readyState === 'live') : []; }

// ---------- WebRTC ----------
async function createPC(peerId, initiator) {
  if (state.pcs.has(peerId)) return state.pcs.get(peerId);
  const pc = new RTCPeerConnection({ iceServers: state.iceServers });
  state.pcs.set(peerId, pc);
  state.initiators.set(peerId, !!initiator);
  // Add my current tracks (camera / mic / screen) — each with track-info
  // so the remote side can classify it. Renegotiation happens via
  // onnegotiationneeded below / the initial offer.
  for (const [stream, media] of [[state.localCam, 'camera'], [state.localMic, 'audio'], [state.screen, 'screen']]) {
    if (!stream) continue;
    for (const t of stream.getTracks()) {
      state.trackInfo.set(t.id, media === 'screen' ? 'screen' : (t.kind === 'audio' ? 'audio' : 'camera'));
      pc.addTrack(t, stream);
      sendTo(peerId, { kind: 'track-info', trackId: t.id, media: state.trackInfo.get(t.id) });
    }
  }
  pc.onicecandidate = (e) => { if (e.candidate) sendSignal({ type: 'ice-candidate', to: peerId, candidate: e.candidate }); };
  pc.onnegotiationneeded = async () => {
    // THE FIX: a track added after connect must trigger a new offer.
    if (state.initiators.get(peerId)) {
      if (pc.signalingState !== 'stable' || pc._negotiating) return;
      pc._negotiating = true;
      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        sendSignal({ type: 'offer', to: peerId, sdp: offer });
      } catch (e) { console.error('renegotiation offer failed', e); }
      pc._negotiating = false;
    } else {
      sendTo(peerId, { kind: 'renegotiate-request' });
    }
  };
  pc.ontrack = (e) => {
    const track = e.track;
    if (!track) return;
    const remote = getRemote(peerId);
    if (track.kind === 'audio') {
      if (!remote.audioStream.getTracks().includes(track)) remote.audioStream.addTrack(track);
      if (!remote.audioEl) {
        const a = new Audio(); a.autoplay = true; a.srcObject = remote.audioStream;
        remote.audioEl = a; a.play().catch(() => {});
      } else {
        remote.audioEl.srcObject = remote.audioStream;
        remote.audioEl.play().catch(() => {});
      }
      track.onended = () => { try { remote.audioStream.removeTrack(track); } catch {} updateMediaUI(); };
      updateMediaUI();
      return;
    }
    // video: camera vs screen, kept in separate streams
    // Never attach an ended track — that is exactly the black-screen case.
    if (track.readyState === 'ended') {
      const remote0 = getRemote(peerId);
      remote0.blackTrack = true;
      updateMediaUI();
      return;
    }
    const media = classifyTrack(track);
    const target = media === 'screen' ? remote.screenStream : remote.camStream;
    remote.blackTrack = false;
    const other = media === 'screen' ? remote.camStream : remote.screenStream;
    try { other.removeTrack(track); } catch {}
    if (!target.getTracks().includes(track)) target.addTrack(track);
    if (media === 'screen') remote.screenSharing = true; else remote.camOn = true;
    track.onended = () => {
      try { target.removeTrack(track); } catch {}
      if (media === 'screen') remote.screenSharing = liveVideoTracks(remote.screenStream).length > 0;
      else remote.camOn = liveVideoTracks(remote.camStream).length > 0;
      updateMediaUI();
    };
    if (e.streams && e.streams[0]) {
      e.streams[0].onremovetrack = (ev) => {
        try { target.removeTrack(ev.track); } catch {}
        updateMediaUI();
      };
    }
    updateMediaUI();
  };
  pc.onconnectionstatechange = () => {
    const remote = getRemote(peerId);
    remote.connectionState = pc.connectionState;
    setConn(pc.connectionState === 'connected' ? 'متصل ✓' : pc.connectionState);
    updateMediaUI();
  };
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

async function renegotiate(peerId) {
  const pc = state.pcs.get(peerId);
  if (!pc) return;
  if (state.initiators.get(peerId)) {
    if (pc.signalingState !== 'stable' || pc._negotiating) return;
    pc._negotiating = true;
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      sendSignal({ type: 'offer', to: peerId, sdp: offer });
    } catch (e) { console.error('renegotiate failed', e); }
    pc._negotiating = false;
  } else {
    sendTo(peerId, { kind: 'renegotiate-request' });
  }
}
async function renegotiateAll() { for (const id of state.pcs.keys()) await renegotiate(id); }

// Add one local track to every PC + announce its type + renegotiate.
async function addLocalTrack(track, stream, media) {
  state.trackInfo.set(track.id, media);
  for (const peerId of state.pcs.keys()) {
    const pc = state.pcs.get(peerId);
    if (!pc) continue;
    if (!pc.getSenders().some(s => s.track === track)) pc.addTrack(track, stream);
    sendTo(peerId, { kind: 'track-info', trackId: track.id, media });
  }
  await renegotiateAll();
}
async function removeLocalTrack(track) {
  if (!track) return;
  for (const pc of state.pcs.values()) {
    const sender = pc.getSenders().find(s => s.track === track);
    if (sender) { try { pc.removeTrack(sender); } catch {} }
  }
  await renegotiateAll();
}

function closePC(peerId) {
  const pc = state.pcs.get(peerId); if (pc) pc.close();
  state.pcs.delete(peerId); state.initiators.delete(peerId); state.dcs.delete(peerId);
  const r = state.remote.get(peerId);
  if (r && r.audioEl) { try { r.audioEl.pause(); r.audioEl.srcObject = null; } catch {} }
  state.remote.delete(peerId);
}

function setupDC(peerId, dc) {
  state.dcs.set(peerId, dc);
  dc.onopen = () => setConn('متصل ✓ (قناة مباشرة)');
  dc.onmessage = (ev) => { try { handleDataMessage(JSON.parse(ev.data), 'dc'); } catch {} };
}

function broadcastData(obj) {
  obj.id = obj.id || uid();
  obj.from = state.myId; obj.fromName = state.name;
  const data = JSON.stringify(obj);
  for (const peerId of state.peers.keys()) {
    const dc = state.dcs.get(peerId);
    if (dc && dc.readyState === 'open') dc.send(data);
    else sendSignal(obj);
  }
}
function sendTo(peerId, obj) {
  obj.id = obj.id || uid(); obj.from = state.myId; obj.fromName = state.name;
  const dc = state.dcs.get(peerId);
  if (dc && dc.readyState === 'open') dc.send(JSON.stringify(obj));
  else sendSignal({ ...obj, to: peerId });
}

// ---------- Data messages (pointer / draw / chat / control / track state) ----------
function handleDataMessage(msg, via) {
  if (!msg || !msg.id || state.seenIds.has(msg.id)) return;
  state.seenIds.add(msg.id);
  if (state.seenIds.size > 2000) state.seenIds.clear();
  const peer = state.peers.get(msg.from) || { name: msg.fromName || 'زميل', color: '#38bdf8' };
  if (msg.kind === 'renegotiate-request') {
    // Only the initiator creates the new offer.
    if (state.initiators.get(msg.from)) renegotiate(msg.from);
    return;
  }
  if (msg.kind === 'track-info' && msg.trackId) {
    state.trackInfo.set(msg.trackId, msg.media === 'screen' ? 'screen' : (msg.media === 'audio' ? 'audio' : 'camera'));
    // A track may already have arrived and been mis-classified by label;
    // move it to the right stream now.
    const remote = state.remote.get(msg.from);
    if (remote) {
      const all = [...remote.camStream.getTracks(), ...remote.screenStream.getTracks()];
      for (const t of all) {
        if (t.id !== msg.trackId) continue;
        const want = msg.media === 'screen' ? remote.screenStream : remote.camStream;
        const other = msg.media === 'screen' ? remote.camStream : remote.screenStream;
        try { other.removeTrack(t); } catch {}
        if (!want.getTracks().includes(t)) want.addTrack(t);
      }
    }
    updateMediaUI();
    return;
  }
  if (msg.kind === 'screen-state') {
    const remote = getRemote(msg.from);
    remote.screenSharing = !!msg.sharing;
    if (!msg.sharing) { /* tracks ending will clear the stream; keep state in sync */ }
    updateMediaUI();
    return;
  }
  if (msg.kind === 'cam-state') {
    const remote = getRemote(msg.from);
    remote.camOn = !!msg.on;
    updateMediaUI();
    return;
  }
  if (msg.kind === 'mic-state') {
    const remote = getRemote(msg.from);
    remote.micOn = !!msg.on;
    updateMediaUI();
    return;
  }
  if (msg.kind === 'pointer') showPointer(msg.from, peer, msg.x, msg.y, msg.controlling);
  else if (msg.kind === 'pointer-click') showClick(msg.x, msg.y, peer);
  else if (msg.kind === 'draw') {
    const a = videoFracToStagePct(msg.from2.x, msg.from2.y), b = videoFracToStagePct(msg.to.x, msg.to.y);
    drawSegment({ x: a.left / 100, y: a.top / 100 }, { x: b.left / 100, y: b.top / 100 }, peer.color);
  }
  else if (msg.kind === 'draw-clear') ctx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
  else if (msg.kind === 'chat') addChat(peer, peer.name, msg.text);
  else if (msg.kind === 'control-request') onControlRequest(msg.from, peer);
  else if (msg.kind === 'control-response') onControlResponse(msg);
  else if (msg.kind === 'control-stop') onControlStop(msg.from);
}

// ---------- Stage / tiles / status ----------
function updateMediaUI() { updateStage(); renderTiles(); updateMediaStatus(); }

function pickStageStream() {
  // Remote screen wins, else the first live remote camera.
  for (const r of state.remote.values()) if (liveVideoTracks(r.screenStream).length) return r.screenStream;
  for (const r of state.remote.values()) if (liveVideoTracks(r.camStream).length) return r.camStream;
  return null;
}
function updateStage() {
  const stream = pickStageStream();
  const video = $('remoteVideo');
  if (stream) {
    if (video.srcObject !== stream) {
      video.srcObject = stream;
      stagePlaying = false;
      // Keep the placeholder visible until the video REALLY plays
      // (see black-screen guard above) — never show a silent black stage.
      setStagePlaceholder('<b>جارٍ استقبال الفيديو…</b><br>تم الاتصال بالزميل، والفيديو قيد التشغيل.');
      video.play().catch(() => {});
      checkStageVideo();
    } else if (stagePlaying || (video.videoWidth > 0 && !video.paused)) {
      $('stagePlaceholder').classList.add('hidden');
    } else {
      checkStageVideo();
    }
  } else {
    if (video.srcObject) video.srcObject = null;
    stagePlaying = false;
    setStagePlaceholder('<b>بانتظار مشاركة الشاشة</b><br>اضغط «مشاركة الشاشة» بالأسفل، أو انتظر زميلك يشارك شاشته.');
  }
}

function renderTiles() {
  const wrap = $('remoteTiles');
  if (!wrap) return;
  wrap.innerHTML = '';
  let any = false;
  for (const [peerId, r] of state.remote.entries()) {
    const name = peerName(peerId);
    if (liveVideoTracks(r.camStream).length) { wrap.appendChild(makeTile(r.camStream, `${name} — كاميرا`, r.micOn)); any = true; }
    if (liveVideoTracks(r.screenStream).length) { wrap.appendChild(makeTile(r.screenStream, `${name} — شاشة`, r.micOn)); any = true; }
  }
  if (state.sharing && state.screen && state.screen.getVideoTracks().some(t => t.readyState === 'live')) {
    wrap.appendChild(makeTile(state.screen, 'شاشتك — أنت')); any = true;
  }
  wrap.classList.toggle('hidden', !any);
}
function makeTile(stream, label, micOn) {
  const div = document.createElement('div'); div.className = 'tile';
  const v = document.createElement('video');
  v.autoplay = true; v.playsInline = true; v.muted = true; v.srcObject = stream;
  v.play().catch(() => {});
  const s = document.createElement('span'); s.className = 'tile-label'; s.textContent = label;
  div.append(v, s);
  if (micOn !== undefined) {
    const m = document.createElement('span'); m.className = 'tile-mic' + (micOn ? '' : ' muted');
    m.textContent = micOn ? '🎙️' : '🔇';
    div.appendChild(m);
  }
  return div;
}

function updateMediaStatus() {
  const el = $('mediaStatus');
  if (!el) return;
  const lines = [];
  if (state.peers.size === 0) {
    lines.push('أنت وحدك في الغرفة الآن — أرسل رمز الغرفة لزميلك لينضم.');
  }
  for (const [peerId, r] of state.remote.entries()) {
    const name = peerName(peerId);
    const conn = r.connectionState || 'new';
    const cam = liveVideoTracks(r.camStream).length ? 'الكاميرا: تعمل' : (r.camOn ? 'الكاميرا: متوقفة مؤقتاً' : 'الكاميرا: غير مشاركة');
    const scr = liveVideoTracks(r.screenStream).length ? 'الشاشة: يشارك الآن' : (r.screenSharing ? 'الشاشة: يشارك (بانتظار الفيديو…)' : 'الشاشة: لا يشارك');
    lines.push(`${name} — الاتصال: ${conn} · ${cam} · ${scr}`);
  }
  const notConnected = [...state.remote.values()].some(r => r.connectionState && r.connectionState !== 'connected');
  if (notConnected && state.peers.size > 0) {
    lines.push('⚠️ الاتصال بين المتصفحين لم يكتمل بعد — جرّب إعادة الدخول، وإذا تكرر فالشبكة تحتاج TURN.');
  }
  // Black-screen diagnosis: a live track is attached but nothing plays.
  const stageStream = pickStageStream();
  if (stageStream && liveVideoTracks(stageStream).length > 0 && !stagePlaying) {
    lines.push('⚠️ الفيديو المستقبل أسود/متوقف: وصل track لكنه لا يعمل — أوقف المشاركة وأعد تشغيلها من الطرف المشارك.');
  }
  if ([...state.remote.values()].some(r => r.blackTrack)) {
    lines.push('⚠️ وصل مسار فيديو منتهٍ (track ended) من أحد المشاركين — يجب أن يعيد تشغيل الكاميرا/الشاشة.');
  }
  // Video/audio are peer-to-peer (WebRTC) — they never go through the server.
  lines.push('الفيديو والصوت مباشران بين المتصفحين (WebRTC peer-to-peer) — السيرفر يعرّف الأجهزة ببعض فقط.');
  el.innerHTML = '';
  for (const line of lines) {
    const d = document.createElement('div'); d.className = 'media-line'; d.textContent = line; el.appendChild(d);
  }
}

// ---------- Participants / chat ----------
function renderParticipants() {
  const ul = $('participantsList'); ul.innerHTML = '';
  const all = [{ id: state.myId, name: state.name + ' (أنت)', email: state.email, color: state.myColor }, ...state.peers.values()];
  $('countLabel').textContent = String(all.length);
  for (const p of all) {
    const li = document.createElement('li');
    const av = document.createElement('span'); av.className = 'avatar'; av.style.background = p.color; av.textContent = (p.name || '?').trim().charAt(0);
    const t = document.createElement('span'); t.textContent = p.name;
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
  const pos = videoFracToStagePct(x, y);
  el.style.left = pos.left + '%'; el.style.top = pos.top + '%';
  el.style.opacity = '1';
  clearTimeout(el._t); el._t = setTimeout(() => { el.style.opacity = '0.25'; }, 4000);
}
function removePointer(peerId) { const el = pointers.get(peerId); if (el) el.remove(); pointers.delete(peerId); }
function showClick(x, y, peer) {
  const r = document.createElement('div'); r.className = 'click-ripple';
  const pos = videoFracToStagePct(x, y);
  r.style.left = pos.left + '%'; r.style.top = pos.top + '%'; r.style.borderColor = peer.color || '#fff';
  $('pointerLayer').appendChild(r); setTimeout(() => r.remove(), 750);
}

stage.addEventListener('mousemove', (e) => {
  if (!state.pointerOn) return;
  const now = Date.now(); if (now - lastPointerSent < 50) return; lastPointerSent = now;
  const p = clientToVideoFrac(e.clientX, e.clientY);
  broadcastData({ kind: 'pointer', x: p.x, y: p.y, controlling: state.controlActive });
});
stage.addEventListener('click', (e) => {
  if (drawCanvas.classList.contains('drawing')) return;
  const p = clientToVideoFrac(e.clientX, e.clientY);
  broadcastData({ kind: 'pointer-click', x: p.x, y: p.y });
});
$('pointerBtn').onclick = () => {
  state.pointerOn = !state.pointerOn;
  $('pointerBtn').classList.toggle('on', state.pointerOn);
  setToolLabel($('pointerBtn'), state.pointerOn ? '👆 المؤشر: مفعّل' : '👆 المؤشر: متوقف');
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
  const p = stagePos(e); // stage fractions, for local drawing
  drawSegment(state.lastDraw, p, state.myColor);
  // Send video-content fractions so the other side draws at the same spot.
  broadcastData({ kind: 'draw', from2: stageFracToVideoFrac(state.lastDraw), to: stageFracToVideoFrac(p) });
  state.lastDraw = p;
});
$('drawBtn').onclick = () => {
  state.drawing = !state.drawing;
  drawCanvas.classList.toggle('drawing', state.drawing);
  $('drawBtn').classList.toggle('on', state.drawing);
  setToolLabel($('drawBtn'), state.drawing ? '✏️ الرسم: مفعّل' : '✏️ الرسم');
};
$('clearDrawBtn').onclick = () => { ctx.clearRect(0, 0, drawCanvas.width, drawCanvas.height); broadcastData({ kind: 'draw-clear' }); };

// ---------- Screen share / camera / mic ----------
$('shareBtn').onclick = async () => {
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    state.screen = stream; state.sharing = true;
    // NEVER set remoteVideo to the local screen — it is a remote-only stage.
    $('shareBtn').classList.add('hidden'); $('stopShareBtn').classList.remove('hidden');
    const track = stream.getVideoTracks()[0];
    if (track) {
      await addLocalTrack(track, stream, 'screen');
      track.onended = () => stopSharing();
    }
    broadcastData({ kind: 'screen-state', sharing: true, trackId: track ? track.id : null });
    updateMediaUI();
  } catch (err) { alert(err && err.name === 'NotAllowedError' ? 'رفضت مشاركة الشاشة من المتصفح.' : 'تعذّرت مشاركة الشاشة — جرّب Chrome على HTTPS.'); }
};
async function stopSharing() {
  if (!state.screen) return;
  const track = state.screen.getVideoTracks()[0];
  if (track) await removeLocalTrack(track);
  state.screen.getTracks().forEach(t => t.stop());
  state.screen = null; state.sharing = false;
  $('shareBtn').classList.remove('hidden'); $('stopShareBtn').classList.add('hidden');
  broadcastData({ kind: 'screen-state', sharing: false });
  updateMediaUI();
}
$('stopShareBtn').onclick = () => { stopSharing(); };

$('camBtn').onclick = async () => {
  try {
    if (!state.localCam) {
      state.localCam = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      $('localVideo').srcObject = state.localCam; $('selfView').classList.remove('hidden');
      state.camOn = true; state.micOn = true;
      for (const t of state.localCam.getTracks()) {
        await addLocalTrack(t, state.localCam, t.kind === 'audio' ? 'audio' : 'camera');
      }
      $('camBtn').classList.add('on'); setToolLabel($('camBtn'), '📷 الكاميرا: تعمل');
      $('micBtn').classList.add('on'); setToolLabel($('micBtn'), '🎙️ المايك: يعمل');
      broadcastData({ kind: 'cam-state', on: true });
      broadcastData({ kind: 'mic-state', on: true });
      updateMediaUI();
      return;
    }
    // Toggle only via track.enabled — no renegotiation needed.
    state.camOn = !state.camOn;
    state.localCam.getVideoTracks().forEach(t => t.enabled = state.camOn);
    $('camBtn').classList.toggle('on', state.camOn);
    setToolLabel($('camBtn'), state.camOn ? '📷 الكاميرا: تعمل' : '📷 الكاميرا');
    broadcastData({ kind: 'cam-state', on: state.camOn });
    updateMediaUI();
  } catch { alert('تعذّرت الكاميرا — اسمح بالكاميرا والمايك من المتصفح.'); }
};
$('micBtn').onclick = async () => {
  try {
    // Mic works even if the camera never started: audio-only stream.
    const audioTrack = () => {
      if (state.localCam) return state.localCam.getAudioTracks()[0];
      if (state.localMic) return state.localMic.getAudioTracks()[0];
      return null;
    };
    if (!audioTrack()) {
      state.localMic = await navigator.mediaDevices.getUserMedia({ audio: true });
      state.micOn = true;
      for (const t of state.localMic.getTracks()) await addLocalTrack(t, state.localMic, 'audio');
      $('micBtn').classList.add('on'); setToolLabel($('micBtn'), '🎙️ المايك: يعمل');
      broadcastData({ kind: 'mic-state', on: true });
      updateMediaUI();
      return;
    }
    state.micOn = !state.micOn;
    const t = audioTrack();
    if (t) t.enabled = state.micOn;
    $('micBtn').classList.toggle('on', state.micOn);
    setToolLabel($('micBtn'), state.micOn ? '🎙️ المايك: يعمل' : '🎙️ المايك');
    broadcastData({ kind: 'mic-state', on: state.micOn });
  } catch { alert('تعذّر المايك — اسمح بالمايك من المتصفح.'); }
};

// ---------- Control request (in-browser pointer control) ----------
$('controlBtn').onclick = () => {
  const target = [...state.peers.keys()][0];
  if (!target) { alert('لا يوجد مشارك آخر في الغرفة بعد.'); return; }
  state.controlTarget = target;
  sendTo(target, { kind: 'control-request' });
  $('controlBtn').disabled = true; setToolLabel($('controlBtn'), '⏳ بانتظار الموافقة…');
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
    setToolLabel($('controlBtn'), '🖱️ تتحكم الآن بالمؤشر');
    $('stopControlBtn').classList.remove('hidden');
    toast('تمت الموافقة — مؤشرك الآن هو المؤشر المسيطر داخل المتصفح. للإيقاف اضغط «إيقاف التحكم فوراً».');
  } else {
    setToolLabel($('controlBtn'), '🖱️ طلب التحكم');
    toast('تم رفض طلب التحكم.');
  }
}
function onControlStop(fromId) {
  if (state.controlGrantedTo === fromId) { state.controlGrantedTo = null; $('stopControlBtn').classList.add('hidden'); renderParticipants(); }
  if (state.controlActive) { state.controlActive = false; setToolLabel($('controlBtn'), '🖱️ طلب التحكم'); $('stopControlBtn').classList.add('hidden'); }
}
$('stopControlBtn').onclick = () => {
  if (state.controlGrantedTo) sendTo(state.controlGrantedTo, { kind: 'control-stop' });
  if (state.controlTarget) sendTo(state.controlTarget, { kind: 'control-stop' });
  broadcastData({ kind: 'control-stop' });
  state.controlActive = false; state.controlGrantedTo = null; state.controlTarget = null;
  $('stopControlBtn').classList.add('hidden');
  $('controlBtn').disabled = false; setToolLabel($('controlBtn'), '🖱️ طلب التحكم');
  renderParticipants(); toast('تم إيقاف التحكم فوراً.');
};

// ---------- Toolbar auto-hide (Zoom-style) ----------
// Shows on any mouse move / touch / key press, hides ~3s after idle.
// It never disappears permanently — any movement brings it back.
let toolbarTimer = null;
function showToolbar() {
  const w = $('stageWrap');
  if (!w) return;
  w.classList.remove('controls-hidden');
  clearTimeout(toolbarTimer);
  toolbarTimer = setTimeout(() => w.classList.add('controls-hidden'), 3000);
}
['mousemove', 'touchstart', 'keydown'].forEach((ev) => document.addEventListener(ev, showToolbar, { passive: true }));
showToolbar();

// ---------- Room utils ----------
$('copyLinkBtn').onclick = async () => {
  const url = `${location.origin}${location.pathname}?room=${encodeURIComponent(state.room)}`;
  try { await navigator.clipboard.writeText(url); setToolLabel($('copyLinkBtn'), '✅ تم النسخ'); setTimeout(() => setToolLabel($('copyLinkBtn'), '🔗 نسخ رابط الغرفة'), 2000); }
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
