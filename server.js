/**
 * Future Shield Meeting — Signaling server
 * ==========================================
 * Small, dependency-light server:
 *  - Serves the static app from ./public (built-in http, no Express)
 *  - WebSocket signaling on /ws (plain `ws` package)
 *  - Relays WebRTC offers / answers / ICE candidates between peers in a room
 *  - Relays pointer / draw / chat / control messages as a FALLBACK when a
 *    peer-to-peer DataChannel is not yet open (media itself is peer-to-peer)
 *
 * Media is NEVER proxied through this server. It only introduces peers.
 * For peers behind strict NATs/firewalls, configure a TURN server via env
 * (see .env.example). Without TURN, some networks will fail to connect —
 * that is a network limitation, not a bug in the app.
 *
 * FS-BATCH1-2026-12-03 — what changed in this round:
 *  - Host role: the first non-companion member to join a room IS the host.
 *    The host admits people from the waiting room, mutes, kicks and can
 *    end the meeting for everyone. If the host leaves, the oldest remaining
 *    member becomes host automatically. All host checks live in ONE place
 *    (isHost() + handleHostCmd()) so a future Admin layer can reuse them.
 *  - Waiting room (Hasan's rule, verbatim): a person WITHOUT the room code
 *    cannot enter without approval — they wait until the host approves or
 *    declines them. A person WITH the room code enters directly at once.
 *    The client sends {type:'join-request'} for the no-code path; the
 *    server only admits them on the host's explicit 'admit' command.
 *  - Host commands are enforced server-side (never trust the client):
 *    mute-one / mute-all / kick / end-all / admit / decline.
 *  - /api/config: TURN credentials are ONLY returned to a peer that has
 *    joined a room (short-lived token issued in the 'joined' reply).
 *    Unauthenticated callers get STUN-only servers + turnConfigured flag.
 *  - Join rate limiting: max 10 join attempts per minute per IP+room.
 *  - Security headers on every response (nosniff, SAMEORIGIN framing).
 *
 * FUTURE ROLES SEAM (design only — NOT built in Batch 1):
 *  Roles, in order: Owner (The Future Shield — us) > Company Admin /
 *  Manager (runs one company) > Host (runs one meeting) > Participant.
 *  Batch 1 builds ONLY the Host layer, deliberately in one place:
 *    - server: isHost() + handleHostCmd() + room.hostId (this file)
 *    - client: isHost / host panel / host commands (public/app.js)
 *  A future Admin/Manager page plugs in HERE, it does not replace this:
 *    - an accounts/companies store (Owner creates a company account,
 *      enables/disables a company, sets its branding/settings)
 *    - a Company Admin role that can manage that company's rooms/hosts
 *    - the Host role stays exactly as it is — an Admin acts *through*
 *      host powers, never around them.
 *  Do NOT add accounts, logins or an admin panel to this file until that
 *  page is designed with Hasan. The seam is the host check + the branding
 *  config (public/brand.js). See README "Future: Admin / Manager".
 *
 * Honest scope:
 *  - REAL: rooms by code, presence, screen share, camera/mic, live pointer,
 *    drawing, chat, control-request approve/deny + instant stop (in-browser).
 *  - REAL (FS-POPOUT-2026-12-02): companion pop-out windows join with
 *    role='companion'. They are INVISIBLE: excluded from presence lists and
 *    from peer-joined/peer-left broadcasts, never counted, never announced.
 *    They still receive the peers list in their own 'joined' reply, later
 *    peer-joined broadcasts, and all relayed room messages + signalling, so
 *    they can pull tracks with 'renegotiate-request'/'want' and watch the
 *    shared screen with pointers on it.
 *  - NOT REAL in a browser: moving the other computer's OS mouse/clicking
 *    its apps. That needs a small desktop agent (Phase 2, see README).
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
};

/* ---------- Batch 1: config tokens + rate limiting ---------- */
const CONFIG_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes, single room
const configTokens = new Map(); // token -> { room, peerId, exp }
function issueConfigToken(roomCode, peerId) {
  const token = crypto.randomBytes(16).toString('hex');
  configTokens.set(token, { room: roomCode, peerId, exp: Date.now() + CONFIG_TOKEN_TTL_MS });
  return token;
}
function validConfigToken(token, roomCode) {
  if (!token) return false;
  const rec = configTokens.get(token);
  if (!rec) return false;
  if (rec.exp < Date.now()) { configTokens.delete(token); return false; }
  return rec.room === roomCode;
}
setInterval(() => {
  const now = Date.now();
  for (const [t, r] of configTokens) if (r.exp < now) configTokens.delete(t);
}, 60 * 1000).unref();

/* Join rate limiting: max 10 attempts / 60s per IP+room, then blocked. */
const JOIN_LIMIT = 10, JOIN_WINDOW_MS = 60 * 1000;
const joinAttempts = new Map(); // key ip|room -> [timestamps]
function joinAllowed(ip, roomCode) {
  const key = ip + '|' + roomCode;
  const now = Date.now();
  const arr = (joinAttempts.get(key) || []).filter(t => now - t < JOIN_WINDOW_MS);
  if (arr.length >= JOIN_LIMIT) { joinAttempts.set(key, arr); return false; }
  arr.push(now);
  joinAttempts.set(key, arr);
  return true;
}

function iceServers(full) {
  const servers = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }];
  if (!full) return servers;
  const turnUrls = (process.env.TURN_URLS || '').split(',').map(s => s.trim()).filter(Boolean);
  if (turnUrls.length > 0) {
    servers.push({
      urls: turnUrls,
      username: process.env.TURN_USERNAME || undefined,
      credential: process.env.TURN_CREDENTIAL || undefined,
    });
  }
  return servers;
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(body);
}

const httpServer = http.createServer((req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname === '/health') {
      return sendJson(res, 200, { ok: true, service: 'future-shield-meeting', rooms: rooms.size, peers: totalPeers() });
    }
    if (url.pathname === '/api/config') {
      // FS-BATCH1: TURN credentials only for a joined peer (token issued
      // in the 'joined'/'admitted' reply). Everyone else gets STUN only.
      const turnConfigured = Boolean((process.env.TURN_URLS || '').trim());
      const token = url.searchParams.get('token') || '';
      const room = normalizeRoom(url.searchParams.get('room') || '');
      const authed = validConfigToken(token, room);
      return sendJson(res, 200, { iceServers: iceServers(authed), turnConfigured });
    }
    // Static files
    let rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    rel = rel.replace(/\\.\\./g, '');
    const filePath = path.join(PUBLIC_DIR, rel);
    if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN' });
      return res.end('Not found');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
      'Referrer-Policy': 'no-referrer',
    });
    fs.createReadStream(filePath).pipe(res);
  } catch (err) {
    console.error('HTTP error:', err);
    if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'server error' });
  }
});

// ---- Rooms / peers (in-memory only; no accounts, no recording) ----
// rooms: Map<roomCode, { members: Map<peerId, peer>, waiting: Map<peerId, peer>,
//                      hostId: string|null, createdAt: number }>
// peer: { id, ws, name, email, color, role, mic, hand, isHost }
const rooms = new Map();
let peerSeq = 0;

function totalPeers() {
  let n = 0;
  for (const r of rooms.values()) n += r.members.size;
  return n;
}

function normalizeRoom(code) {
  return String(code || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 20);
}

function getRoom(roomCode) {
  if (!rooms.has(roomCode)) {
    rooms.set(roomCode, { members: new Map(), waiting: new Map(), hostId: null, createdAt: Date.now() });
  }
  return rooms.get(roomCode);
}

function roomPeers(roomCode) {
  const r = rooms.get(roomCode);
  return r ? [...r.members.values()] : [];
}

function broadcast(roomCode, exceptId, msg) {
  const room = rooms.get(roomCode);
  if (!room) return;
  const data = JSON.stringify(msg);
  for (const [id, peer] of room.members.entries()) {
    if (id !== exceptId && peer.ws.readyState === 1) peer.ws.send(data);
  }
}

function sendTo(roomCode, peerId, msg) {
  const room = rooms.get(roomCode);
  const peer = room && room.members.get(peerId);
  if (peer && peer.ws.readyState === 1) peer.ws.send(JSON.stringify(msg));
}

function presenceList(roomCode) {
  /* Companions are invisible: they never appear in anyone's peers list. */
  return roomPeers(roomCode).filter(p => p.role !== 'companion')
    .map(p => ({ id: p.id, name: p.name, email: p.email, color: p.color,
                 isHost: p.id === rooms.get(roomCode).hostId,
                 mic: !!p.mic, hand: !!p.hand }));
}

/* ---------- Host authority: ONE place (future Admin plugs in here) ---------- */
function isHost(roomCode, peerId) {
  const room = rooms.get(roomCode);
  return !!room && room.hostId === peerId;
}

function transferHostIfNeeded(roomCode) {
  const room = rooms.get(roomCode);
  if (!room) return;
  if (room.hostId && room.members.has(room.hostId)) return;
  // Oldest remaining non-companion member becomes host.
  let next = null;
  for (const p of room.members.values()) {
    if (p.role !== 'companion') { next = p; break; }
  }
  room.hostId = next ? next.id : null;
  if (next) {
    next.isHost = true;
    sendTo(roomCode, next.id, { type: 'host', isHost: true, message: 'صرت مضيف الغرفة — غادر المضيف السابق.' });
    broadcast(roomCode, next.id, { type: 'host-changed', hostId: next.id, hostName: next.name });
  }
}

/* FS-BATCH1: participant limit — ONE clear constant (Hasan, 3 Dec 2026).
 * Practical target is 10 (comfortable for a 7-8 person team + guests).
 * Reason: Mesh WebRTC — every participant connects to every other, so
 * video/audio traffic grows with each person; above ~10 the tiles get
 * tiny and the network gets heavy. Changeable per company later (it will
 * live in the company settings / FS_BRAND.limits). For 20+ people in the
 * future we will need an SFU (e.g. LiveKit/mediasoup) instead of Mesh —
 * that is a later phase, NOT Batch 1. Full rooms send the joiner to the
 * waiting room with a "room full" message instead of letting them in. */
const MAX_PARTICIPANTS = 10;
function memberCount(room) {
  let n = 0;
  for (const p of room.members.values()) if (p.role !== 'companion') n++;
  return n;
}

const COLORS = ['#38bdf8', '#f59e0b', '#34d399', '#f472b6', '#a78bfa', '#fb7185'];

const wss = new WebSocketServer({ server: httpServer, path: '/ws' });

wss.on('connection', (ws, req) => {
  const ip = (req && req.socket && req.socket.remoteAddress) || 'unknown';
  const peerId = `p${++peerSeq}_${Date.now().toString(36)}`;
  let roomCode = null;
  let name = '';
  let email = '';
  let role = 'member';
  let color = COLORS[peerSeq % COLORS.length];
  let inWaiting = false;

  function admitWaiting(waitId) {
    const room = rooms.get(roomCode);
    if (!room) return;
    const w = room.waiting.get(waitId);
    if (!w) return;
    if (memberCount(room) >= MAX_PARTICIPANTS) {
      // No free slot yet — keep them waiting, tell the host why.
      sendTo(roomCode, peerId, { type: 'admit-failed', message: 'الغرفة ممتلئة (' + MAX_PARTICIPANTS + '/' + MAX_PARTICIPANTS + ') — لا يوجد مكان فارغ بعد. انتظر حتى يخرج أحد ثم اقبل الطلب.' });
      return;
    }
    room.waiting.delete(waitId);
    room.members.set(waitId, w);
    w.inWaiting = false;
    const token = issueConfigToken(roomCode, waitId);
    if (w.ws.readyState === 1) {
      w.ws.send(JSON.stringify({
        type: 'admitted', id: waitId, room: roomCode, color: w.color,
        peers: presenceList(roomCode).filter(p => p.id !== waitId),
        isHost: false, hostId: room.hostId, configToken: token,
      }));
    }
    broadcast(roomCode, waitId, { type: 'peer-joined', peer: { id: waitId, name: w.name, email: w.email, color: w.color, isHost: false } });
    console.log(`[admit] ${w.name} -> ${roomCode} (${room.members.size} in room)`);
  }

  function handleHostCmd(msg) {
    // FS-BATCH1: host commands are enforced HERE. A non-host asking is ignored.
    if (!roomCode || !isHost(roomCode, peerId)) return;
    const room = rooms.get(roomCode);
    if (!room) return;
    const cmd = msg.cmd;
    if (cmd === 'admit' && msg.to) { admitWaiting(msg.to); return; }
    if (cmd === 'decline' && msg.to) {
      const w = room.waiting.get(msg.to);
      if (w) {
        room.waiting.delete(msg.to);
        if (w.ws.readyState === 1) w.ws.send(JSON.stringify({ type: 'declined', message: 'رفض المضيف دخولك إلى الغرفة.' }));
        try { w.ws.close(); } catch (e) {}
        console.log(`[decline] ${w.name} x ${roomCode}`);
      }
      return;
    }
    if (cmd === 'mute-one' && msg.to) {
      sendTo(roomCode, msg.to, { type: 'host-mute', muted: true, byHost: true });
      return;
    }
    if (cmd === 'mute-all') {
      for (const [id, p] of room.members.entries()) {
        if (id !== peerId && p.role !== 'companion') sendTo(roomCode, id, { type: 'host-mute', muted: true, byHost: true });
      }
      broadcast(roomCode, peerId, { type: 'host-muted-all', byName: name });
      return;
    }
    if (cmd === 'kick' && msg.to) {
      const target = room.members.get(msg.to);
      if (target) {
        if (target.ws.readyState === 1) target.ws.send(JSON.stringify({ type: 'kicked', message: 'أخرجك المضيف من الغرفة.' }));
        try { target.ws.close(); } catch (e) {}
        console.log(`[kick] ${target.name} x ${roomCode} (by host)`);
      }
      return;
    }
    if (cmd === 'end-all') {
      broadcast(roomCode, null, { type: 'meeting-ended', message: 'أنهى المضيف الاجتماع للجميع.' });
      for (const p of room.members.values()) { try { p.ws.close(); } catch (e) {} }
      rooms.delete(roomCode);
      console.log(`[end-all] ${roomCode} (by host)`);
      return;
    }
  }

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (!msg || (typeof msg.type !== 'string' && typeof msg.kind !== 'string')) return;

    /* ---- Waiting-room request (no-code path) ---- */
    if (msg.type === 'join-request') {
      const rc = normalizeRoom(msg.room);
      name = String(msg.name || 'ضيف').slice(0, 60);
      email = String(msg.email || '').slice(0, 120);
      if (!rc) { ws.send(JSON.stringify({ type: 'error', message: 'رمز الغرفة مفقود' })); return; }
      if (!joinAllowed(ip, rc)) {
        ws.send(JSON.stringify({ type: 'error', code: 'rate-limited', message: 'محاولات دخول كثيرة على هاي الغرفة — انتظر دقيقة وحاول مرة ثانية.' }));
        return;
      }
      const room = rooms.get(rc);
      if (!room || room.members.size === 0 || !room.hostId || !room.members.has(room.hostId)) {
        ws.send(JSON.stringify({ type: 'error', message: 'الغرفة غير موجودة أو لا يوجد مضيف فيها حاليًا — اطلب رمز الغرفة من المضيف وادخل به مباشرة.' }));
        return;
      }
      roomCode = rc;
      role = 'member';
      color = COLORS[(room.members.size + room.waiting.size) % COLORS.length];
      inWaiting = true;
      room.waiting.set(peerId, { id: peerId, ws, name, email, color, role, mic: false, hand: false, inWaiting: true });
      ws.send(JSON.stringify({ type: 'waiting', id: peerId, room: roomCode }));
      // Notify ONLY the host (with a bell on their side).
      sendTo(roomCode, room.hostId, { type: 'waiting-request', peer: { id: peerId, name, email, color } });
      console.log(`[waiting] ${name} requests ${roomCode} (host=${room.hostId})`);
      return;
    }

    if (msg.type === 'host-cmd') { handleHostCmd(msg); return; }

    if (msg.type === 'join') {
      roomCode = normalizeRoom(msg.room);
      name = String(msg.name || 'ضيف').slice(0, 60);
      email = String(msg.email || '').slice(0, 120);
      role = msg.role === 'companion' ? 'companion' : 'member';
      if (!roomCode) { ws.send(JSON.stringify({ type: 'error', message: 'رمز الغرفة مفقود' })); return; }
      // FS-BATCH1: full room is checked BEFORE the rate limit, so the 11th
      // person gets 'room full' + a waiting-room seat — not 'too many
      // attempts'. (Guessing codes for rooms that are not full is still
      // limited below, so brute-force protection is unchanged.)
      const existingRoom = rooms.get(roomCode);
      if (existingRoom && role !== 'companion' && memberCount(existingRoom) >= MAX_PARTICIPANTS) {
        color = COLORS[(existingRoom.members.size + existingRoom.waiting.size) % COLORS.length];
        inWaiting = true;
        existingRoom.waiting.set(peerId, { id: peerId, ws, name, email, color, role, mic: false, hand: false, inWaiting: true });
        ws.send(JSON.stringify({ type: 'room-full', id: peerId, room: roomCode, message: 'الغرفة ممتلئة (' + MAX_PARTICIPANTS + '/' + MAX_PARTICIPANTS + ') — أنت في غرفة الانتظار، والمضيف يقبلك أول ما يفضى مكان.' }));
        sendTo(roomCode, existingRoom.hostId, { type: 'waiting-request', peer: { id: peerId, name, email, color }, full: true });
        console.log(`[room-full] ${name} waits for ${roomCode} (${MAX_PARTICIPANTS}/${MAX_PARTICIPANTS})`);
        return;
      }
      // FS-BATCH1: companions (the same person's pop-out window) never
      // consume a join-attempt slot — they are the same user re-connecting,
      // not a new joiner, and they cannot become host or admit anyone.
      if (role !== 'companion' && !joinAllowed(ip, roomCode)) {
        ws.send(JSON.stringify({ type: 'error', code: 'rate-limited', message: 'محاولات دخول كثيرة على هاي الغرفة — انتظر دقيقة وحاول مرة ثانية.' }));
        return;
      }
      const room = getRoom(roomCode);
      const becomesHost = role !== 'companion' && !room.hostId;
      if (becomesHost) room.hostId = peerId;
      color = COLORS[room.members.size % COLORS.length];
      room.members.set(peerId, { id: peerId, ws, name, email, color, role, mic: false, hand: false, isHost: becomesHost });
      const token = issueConfigToken(roomCode, peerId);
      // Tell the joiner who is already here (they will initiate offers)
      ws.send(JSON.stringify({
        type: 'joined', id: peerId, room: roomCode, color,
        peers: presenceList(roomCode).filter(p => p.id !== peerId),
        isHost: becomesHost, hostId: room.hostId, configToken: token,
      }));
      // Tell everyone else — unless this joiner is an invisible companion.
      if (role !== 'companion') {
        broadcast(roomCode, peerId, { type: 'peer-joined', peer: { id: peerId, name, email, color, isHost: becomesHost } });
      }
      console.log(`[join] ${name} -> ${roomCode} (${room.members.size} in room, role=${role}${becomesHost ? ', HOST' : ''})`);
      return;
    }

    if (!roomCode || !rooms.has(roomCode)) return;
    const room = rooms.get(roomCode);
    const me = room.members.get(peerId);
    if (!me) return; // waiting peers cannot signal/relay until admitted

    // Direct signaling relay (offer / answer / ice-candidate)
    if (['offer', 'answer', 'ice-candidate'].includes(msg.type)) {
      const target = room.members.get(msg.to);
      if (target && target.ws.readyState === 1) {
        target.ws.send(JSON.stringify({ ...msg, from: peerId, fromName: name }));
      }
      return;
    }

    // Room broadcast fallback: pointer / draw / chat / control-* /
    // track-info / renegotiate / cam-state / screen-state / mic-state /
    // hand / reaction.
    const relayKind = msg.type || msg.kind;
    if (['pointer', 'pointer-click', 'draw', 'draw-clear', 'chat', 'control-request', 'control-response', 'control-stop', 'screen-state', 'cam-state', 'mic-state', 'hand', 'reaction', 'track-info', 'renegotiate-request'].includes(relayKind)) {
      // Remember mic/hand state so presence lists stay truthful.
      if (relayKind === 'mic-state') { me.mic = !!msg.mic && !msg.muted; me.muted = !!msg.muted; }
      if (relayKind === 'hand') { me.hand = !!msg.raised; me.handAt = msg.raised ? Date.now() : 0; }
      // Direct messages (control-request/response/stop) go only to `to` when set;
      // room-wide messages (pointer/draw/chat) go to everyone else.
      if (msg.to && room.members.has(msg.to)) {
        const target = room.members.get(msg.to);
        if (target.ws.readyState === 1) target.ws.send(JSON.stringify({ ...msg, from: peerId, fromName: name }));
      } else {
        broadcast(roomCode, peerId, { ...msg, from: peerId, fromName: name });
      }
      return;
    }
  });

  const leave = () => {
    if (!roomCode) return;
    const room = rooms.get(roomCode);
    if (!room) { roomCode = null; return; }
    if (inWaiting) {
      room.waiting.delete(peerId);
      // Tell the host the request is gone.
      if (room.hostId) sendTo(roomCode, room.hostId, { type: 'waiting-left', id: peerId, name });
      console.log(`[waiting-leave] ${name} <- ${roomCode}`);
      roomCode = null;
      return;
    }
    if (room.members.has(peerId)) {
      const wasHost = room.hostId === peerId;
      room.members.delete(peerId);
      /* A companion leaving is silent too — nobody ever knew it was there. */
      if (role !== 'companion') {
        broadcast(roomCode, peerId, { type: 'peer-left', id: peerId, name });
      }
      console.log(`[leave] ${name} <- ${roomCode} (${room.members.size} left, role=${role})`);
      if (room.members.size === 0 && room.waiting.size === 0) {
        rooms.delete(roomCode);
      } else if (wasHost) {
        transferHostIfNeeded(roomCode);
      }
    }
    roomCode = null;
  };

  ws.on('close', leave);
  ws.on('error', () => leave());
});

httpServer.listen(PORT, HOST, () => {
  console.log(`Future Shield Meeting running at http://${HOST}:${PORT}`);
  console.log(`Health: http://${HOST}:${PORT}/health  |  TURN configured: ${Boolean((process.env.TURN_URLS || '').trim())}`);
});
