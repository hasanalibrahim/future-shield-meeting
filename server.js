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

function iceServers() {
  const servers = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }];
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
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

const httpServer = http.createServer((req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname === '/health') {
      return sendJson(res, 200, { ok: true, service: 'future-shield-meeting', rooms: rooms.size, peers: totalPeers() });
    }
    if (url.pathname === '/api/config') {
      const turnConfigured = Boolean((process.env.TURN_URLS || '').trim());
      return sendJson(res, 200, { iceServers: iceServers(), turnConfigured });
    }
    // Static files
    let rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    rel = rel.replace(/\\.\\./g, '');
    const filePath = path.join(PUBLIC_DIR, rel);
    if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  } catch (err) {
    console.error('HTTP error:', err);
    if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'server error' });
  }
});

// ---- Rooms / peers (in-memory only; no accounts, no recording) ----
// rooms: Map<roomCode, Map<peerId, { ws, name, email, color }>>
const rooms = new Map();
let peerSeq = 0;

function totalPeers() {
  let n = 0;
  for (const r of rooms.values()) n += r.size;
  return n;
}

function normalizeRoom(code) {
  return String(code || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 20);
}

function roomPeers(roomCode) {
  return [...(rooms.get(roomCode) || new Map()).values()];
}

function broadcast(roomCode, exceptId, msg) {
  const room = rooms.get(roomCode);
  if (!room) return;
  const data = JSON.stringify(msg);
  for (const [id, peer] of room.entries()) {
    if (id !== exceptId && peer.ws.readyState === 1) peer.ws.send(data);
  }
}

function presenceList(roomCode) {
  /* Companions are invisible: they never appear in anyone's peers list. */
  return roomPeers(roomCode).filter(p => p.role !== 'companion')
    .map(p => ({ id: p.id, name: p.name, email: p.email, color: p.color }));
}

const COLORS = ['#38bdf8', '#f59e0b', '#34d399', '#f472b6', '#a78bfa', '#fb7185'];

const wss = new WebSocketServer({ server: httpServer, path: '/ws' });

wss.on('connection', (ws) => {
  const peerId = `p${++peerSeq}_${Date.now().toString(36)}`;
  let roomCode = null;
  let name = '';
  let email = '';
  let role = 'member';
  let color = COLORS[peerSeq % COLORS.length];

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (!msg || (typeof msg.type !== 'string' && typeof msg.kind !== 'string')) return;
    // Data messages from the client carry {kind:'chat'|'pointer'|...} with
    // NO `type` field — previously the server dropped them all. Relay by
    // type OR kind. (Fixed Dec 2026.)

    if (msg.type === 'join') {
      roomCode = normalizeRoom(msg.room);
      name = String(msg.name || 'ضيف').slice(0, 60);
      email = String(msg.email || '').slice(0, 120);
      role = msg.role === 'companion' ? 'companion' : 'member';
      if (!roomCode) { ws.send(JSON.stringify({ type: 'error', message: 'رمز الغرفة مفقود' })); return; }
      if (!rooms.has(roomCode)) rooms.set(roomCode, new Map());
      const room = rooms.get(roomCode);
      color = COLORS[room.size % COLORS.length];
      room.set(peerId, { id: peerId, ws, name, email, color, role });
      // Tell the joiner who is already here (they will initiate offers)
      ws.send(JSON.stringify({ type: 'joined', id: peerId, room: roomCode, color, peers: presenceList(roomCode).filter(p => p.id !== peerId) }));
      // Tell everyone else — unless this joiner is an invisible companion.
      if (role !== 'companion') {
        broadcast(roomCode, peerId, { type: 'peer-joined', peer: { id: peerId, name, email, color } });
      }
      console.log(`[join] ${name} -> ${roomCode} (${room.size} in room, role=${role})`);
      return;
    }

    if (!roomCode || !rooms.has(roomCode)) return;

    // Direct signaling relay (offer / answer / ice-candidate)
    if (['offer', 'answer', 'ice-candidate'].includes(msg.type)) {
      const target = rooms.get(roomCode).get(msg.to);
      if (target && target.ws.readyState === 1) {
        target.ws.send(JSON.stringify({ ...msg, from: peerId, fromName: name }));
      }
      return;
    }

    // Room broadcast fallback: pointer / draw / chat / control-* /
    // track-info / renegotiate / cam-state / screen-state.
    // The client prefers the DataChannel and only uses the WS for these
    // when the DataChannel is not open yet, so duplicates are avoided
    // client-side (each message carries a unique id, deduped in app.js).
    // Match on msg.type OR msg.kind — data messages have kind only.
    const relayKind = msg.type || msg.kind;
    if (['pointer', 'pointer-click', 'draw', 'draw-clear', 'chat', 'control-request', 'control-response', 'control-stop', 'screen-state', 'cam-state', 'mic-state', 'track-info', 'renegotiate-request'].includes(relayKind)) {
      // Direct messages (control-request/response/stop) go only to `to` when set;
      // room-wide messages (pointer/draw/chat) go to everyone else.
      if (msg.to && rooms.get(roomCode).has(msg.to)) {
        const target = rooms.get(roomCode).get(msg.to);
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
    if (room) {
      room.delete(peerId);
      /* A companion leaving is silent too — nobody ever knew it was there. */
      if (role !== 'companion') {
        broadcast(roomCode, peerId, { type: 'peer-left', id: peerId, name });
      }
      console.log(`[leave] ${name} <- ${roomCode} (${room.size} left, role=${role})`);
      if (room.size === 0) rooms.delete(roomCode);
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
