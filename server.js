/* FS-BATCH2-CLEAN-2026-12-03: reviewed and cleaned 2026-12-03 — normaliseProject drops non-http(s) links; static .. strip fixed; stored project ids validated with validId() before filesystem use. */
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
 * FS-BATCH2-2026-12-03 — Workspace + files (Phase 1):
 *  - Workspace API: GET/POST /api/workspace (projects + tasks + notes +
 *    links + file METADATA only, stored in data/workspace.json).
 *  - File API: POST /api/files (multipart upload, validated type/size),
 *    GET /api/files/:id (preview/download), DELETE /api/files/:id,
 *    DELETE /api/workspace/projects/:id. Files live in data/uploads/.
 *  - HONEST LIMIT (Hasan was told this plainly): Railway's filesystem is
 *    EPHEMERAL across redeploys, so uploaded files are NOT guaranteed
 *    permanent yet. Project metadata also mirrors to the browser's
 *    localStorage, but server files need object storage later (Phase 2).
 *    The client shows this note under the Projects section.
 *  - 'file-shared' / 'file-deleted' room messages are relayed like chat,
 *    so everyone in the meeting refreshes the Shared Files panel.
 *  - Roles seam unchanged: Owner > Company Admin/Manager > Host >
 *    Participant — still Host-only here (isHost / handleHostCmd).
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

/* ---------- FS-BATCH2: Workspace store (Phase 1) ---------- */
const DATA_DIR = path.join(__dirname, 'data');
const WORKSPACE_FILE = path.join(DATA_DIR, 'workspace.json');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const AUTH_FILE = path.join(DATA_DIR, 'auth.json'); /* FS-AUTH 2026-12-22: accounts+sessions (hashed pw). NOTE: Railway FS ephemeral until private DB linked — accounts may vanish on redeploy; shape is DB-ready. */
try { fs.mkdirSync(UPLOADS_DIR, { recursive: true }); } catch (e) {}
/* Limits (Hasan, 3 Dec 2026 — enforced on server AND client):
 * 10 MB per file, 50 MB per project, 20 files per project (Phase 1). */
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_PROJECT_BYTES = 50 * 1024 * 1024;
const MAX_FILES_PER_PROJECT = 20;
const ALLOWED_EXTS = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.webp': 'image/webp', '.gif': 'image/gif', '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  '.webm': 'video/webm', '.mp4': 'video/mp4',
  '.zip': 'application/zip',
};
/* FS-PLAN 2026-12-22 (Hasan): مجاني vs احترافي. Core meeting always free.
   Default tier is pro so the existing team is never broken; the owner can
   switch to free / custom limits in لوحة تحكم المالك. limits.projects 0 =
   unlimited. No payment yet — upgrade is a contact request. */
const PLAN_PRESETS = {
  free: { projects: 5, participants: 4, recording: false, tasksReview: false,
    features: { pointer: true, workspace: true, recording: false, tasksReview: false, whiteLabel: false } },
  pro: { projects: 0, participants: 10, recording: true, tasksReview: true,
    features: { pointer: true, workspace: true, recording: true, tasksReview: true, whiteLabel: false } },
};
/* FS-FEATURES: premium toggles per plan + per account override.
   Basics stay open at first (pointer/workspace); recording, tasks/review
   and own-copy white-label are premium. Mouse permission/control is
   «قريبًا» only — true OS control was dropped as too complex, never promised. */
const FEATURE_KEYS = ['pointer', 'workspace', 'recording', 'tasksReview', 'whiteLabel'];
function normaliseFeatures(f, base) {
  const out = {};
  FEATURE_KEYS.forEach(k => { out[k] = f && typeof f[k] === 'boolean' ? f[k] : !!(base && base[k]); });
  return out;
}
function effectiveFeatures(ws, user) {
  const plan = planOf(ws);
  const out = normaliseFeatures(plan.limits.features, PLAN_PRESETS[plan.tier].features);
  if (user && user.features) FEATURE_KEYS.forEach(k => {
    if (typeof user.features[k] === 'boolean') out[k] = user.features[k];
  });
  if (user && user.role === 'owner') { out.workspace = true; } /* owner never locked out */
  return out;
}
function normalisePlan(plan) {
  const tier = plan && plan.tier === 'free' ? 'free' : 'pro';
  const base = PLAN_PRESETS[tier];
  const l = (plan && plan.limits) || {};
  return { tier, limits: {
    projects: Number.isFinite(Number(l.projects)) && l.projects !== undefined ? Math.max(0, Math.round(Number(l.projects))) : base.projects,
    participants: Number.isFinite(Number(l.participants)) && l.participants !== undefined ? Math.max(2, Math.min(10, Math.round(Number(l.participants)))) : base.participants,
    recording: typeof l.recording === 'boolean' ? l.recording : base.recording,
    tasksReview: typeof l.tasksReview === 'boolean' ? l.tasksReview : base.tasksReview,
    features: normaliseFeatures(l.features, base.features),
  } };
}
function planOf(ws) { return normalisePlan(ws && ws.plan); }
function emptyWorkspace() { return { version: 1, projects: [], accounts: [], plan: normalisePlan(null) }; }
function normaliseAccount(a) {
  if (!a || typeof a !== 'object' || typeof a.email !== 'string' || !a.email.trim()) return null;
  return {
    id: String(a.id || '').slice(0, 64), name: String(a.name || '').slice(0, 60),
    email: String(a.email).slice(0, 120),
    role: ['owner', 'manager', 'member'].includes(a.role) ? a.role : 'member',
    color: typeof a.color === 'string' ? a.color.slice(0, 24) : '#c9a227',
    createdAt: typeof a.createdAt === 'number' ? a.createdAt : Date.now(),
    lastSeenAt: typeof a.lastSeenAt === 'number' ? a.lastSeenAt : Date.now(),
  };
}
function normaliseProject(p) {
  if (!p || typeof p !== 'object') return null;
  if (typeof p.id !== 'string' || !p.id || typeof p.name !== 'string' || !p.name.trim()) return null;
  return {
    id: String(p.id).slice(0, 64),
    name: String(p.name).slice(0, 120),
    description: typeof p.description === 'string' ? p.description.slice(0, 500) : '',
    color: typeof p.color === 'string' ? p.color.slice(0, 24) : 'gold',
    system: p.system === true,
    createdAt: typeof p.createdAt === 'number' ? p.createdAt : Date.now(),
    createdBy: typeof p.createdBy === 'string' ? p.createdBy.slice(0, 60) : '',
    updatedAt: typeof p.updatedAt === 'number' ? p.updatedAt : Date.now(),
    /* FS-REVIEW: manager marks complete/delivered/archived + summary */
    status: ['active', 'complete', 'delivered', 'archived'].includes(p.status) ? p.status : 'active',
    completedAt: typeof p.completedAt === 'number' ? p.completedAt : 0,
    completedBy: typeof p.completedBy === 'string' ? p.completedBy.slice(0, 60) : '',
    summary: typeof p.summary === 'string' ? p.summary.slice(0, 8000) : '',
    tasks: Array.isArray(p.tasks) ? p.tasks.filter(t => t && typeof t.title === 'string').map(t => ({
      id: String(t.id || '').slice(0, 64), title: String(t.title).slice(0, 200),
      details: typeof t.details === 'string' ? t.details.slice(0, 1000) : '',
      assignee: typeof t.assignee === 'string' ? t.assignee.slice(0, 60) : '',
      status: ['todo', 'doing', 'done'].includes(t.status) ? t.status : 'todo',
      due: typeof t.due === 'string' ? t.due.slice(0, 10) : '',
      createdAt: typeof t.createdAt === 'number' ? t.createdAt : Date.now(),
      /* FS-PROJROOM 2026-12-21: per-person task, flexible window, timer */
      assigneeEmail: typeof t.assigneeEmail === 'string' ? t.assigneeEmail.trim().toLowerCase().slice(0, 120) : '',
      windowStart: typeof t.windowStart === 'string' ? t.windowStart.slice(0, 16) : '',
      windowEnd: typeof t.windowEnd === 'string' ? t.windowEnd.slice(0, 16) : '',
      progress: Math.max(0, Math.min(100, Math.round(Number(t.progress) || 0))),
      notes: typeof t.notes === 'string' ? t.notes.slice(0, 2000) : '',
      assignedBy: typeof t.assignedBy === 'string' ? t.assignedBy.slice(0, 60) : '',
      timerState: ['idle', 'working', 'break', 'done'].includes(t.timerState) ? t.timerState : 'idle',
      workSec: Math.max(0, Math.round(Number(t.workSec) || 0)),
      breakSec: Math.max(0, Math.round(Number(t.breakSec) || 0)),
      segStart: typeof t.segStart === 'number' ? t.segStart : 0,
      finishedAt: typeof t.finishedAt === 'number' ? t.finishedAt : 0,
      /* FS-REVIEW 2026-12-21: submit (ثبتها) + manager review, structured
         for a future tasks-system link (stable ids/emails/timestamps). */
      submission: (t.submission && typeof t.submission === 'object') ? {
        status: ['submitted', 'approved', 'changes-requested'].includes(t.submission.status) ? t.submission.status : 'submitted',
        submittedAt: typeof t.submission.submittedAt === 'number' ? t.submission.submittedAt : 0,
        by: String(t.submission.by || '').slice(0, 60),
        byEmail: String(t.submission.byEmail || '').trim().toLowerCase().slice(0, 120),
        workSec: Math.max(0, Math.round(Number(t.submission.workSec) || 0)),
        breakSec: Math.max(0, Math.round(Number(t.submission.breakSec) || 0)),
        progress: Math.max(0, Math.min(100, Math.round(Number(t.submission.progress) || 0))),
        notes: String(t.submission.notes || '').slice(0, 4000),
        files: Array.isArray(t.submission.files) ? t.submission.files.slice(0, 20).map(f => ({
          id: String((f && f.id) || '').slice(0, 64), name: String((f && f.name) || '').slice(0, 200) })) : [],
        links: Array.isArray(t.submission.links) ? t.submission.links
          .filter(u => typeof u === 'string' && /^https?:\/\//i.test(u.trim())).slice(0, 20)
          .map(u => String(u).slice(0, 2000)) : [],
        review: (t.submission.review && typeof t.submission.review === 'object') ? {
          decision: ['approved', 'changes-requested'].includes(t.submission.review.decision) ? t.submission.review.decision : '',
          note: String(t.submission.review.note || '').slice(0, 2000),
          accuracy: Math.max(0, Math.min(5, Math.round(Number(t.submission.review.accuracy) || 0))),
          quality: Math.max(0, Math.min(5, Math.round(Number(t.submission.review.quality) || 0))),
          by: String(t.submission.review.by || '').slice(0, 60),
          byEmail: String(t.submission.review.byEmail || '').trim().toLowerCase().slice(0, 120),
          at: typeof t.submission.review.at === 'number' ? t.submission.review.at : 0,
        } : null,
      } : null,
    })) : [],
    notes: Array.isArray(p.notes) ? p.notes.filter(n => n && typeof n.text === 'string').map(n => ({
      id: String(n.id || '').slice(0, 64), text: String(n.text).slice(0, 4000),
      author: typeof n.author === 'string' ? n.author.slice(0, 60) : '',
      createdAt: typeof n.createdAt === 'number' ? n.createdAt : Date.now(),
      updatedAt: typeof n.updatedAt === 'number' ? n.updatedAt : Date.now(),
    })) : [],
    links: Array.isArray(p.links) ? p.links.filter(l => l && typeof l.url === 'string' && /^https?:\/\//i.test(l.url.trim())).map(l => ({
      id: String(l.id || '').slice(0, 64), title: String(l.title || '').slice(0, 200),
      url: String(l.url).slice(0, 2000),
      createdAt: typeof l.createdAt === 'number' ? l.createdAt : Date.now(),
    })) : [],
    meetings: Array.isArray(p.meetings) ? p.meetings.filter(m => m && typeof m.id === 'string').slice(0, 200).map(m => ({
      id: String(m.id).slice(0, 64), roomCode: String(m.roomCode || '').slice(0, 32),
      startedAt: typeof m.startedAt === 'number' ? m.startedAt : Date.now(),
      endedAt: typeof m.endedAt === 'number' ? m.endedAt : 0,
      attendees: Array.isArray(m.attendees) ? m.attendees.slice(0, 50).map(a => String(a).slice(0, 60)) : [],
      chat: Array.isArray(m.chat) ? m.chat.slice(-200).map(c => ({ name: String((c && c.name) || '').slice(0, 60), text: String((c && c.text) || '').slice(0, 1000), at: typeof (c && c.at) === 'number' ? c.at : 0 })) : [],
      files: Array.isArray(m.files) ? m.files.slice(0, 50).map(f => ({ id: String((f && f.id) || '').slice(0, 64), name: String((f && f.name) || '').slice(0, 200), uploader: String((f && f.uploader) || '').slice(0, 60) })) : [],
      decisions: typeof m.decisions === 'string' ? m.decisions.slice(0, 2000) : '',
      recording: (m.recording && typeof m.recording === 'object') ? {
        fileId: String(m.recording.fileId || '').slice(0, 64),
        name: String(m.recording.name || '').slice(0, 200),
        url: /^\/api\/files\//.test(String(m.recording.url || '')) ? String(m.recording.url).slice(0, 200) : '',
        size: typeof m.recording.size === 'number' ? m.recording.size : 0,
        durationSec: typeof m.recording.durationSec === 'number' ? m.recording.durationSec : 0,
        startedAt: typeof m.recording.startedAt === 'number' ? m.recording.startedAt : 0,
        by: String(m.recording.by || '').slice(0, 60),
        byEmail: String(m.recording.byEmail || '').slice(0, 120),
      } : null,
    })) : [],
    members: Array.isArray(p.members) ? p.members.filter(m => m && typeof m.name === 'string').slice(0, 100).map(m => ({
      id: String(m.id || '').slice(0, 64), name: String(m.name).slice(0, 60),
      email: typeof m.email === 'string' ? m.email.slice(0, 120) : '',
      role: ['owner', 'manager', 'member'].includes(m.role) ? m.role : 'member',
      color: typeof m.color === 'string' ? m.color.slice(0, 24) : '#c9a227',
    })) : [],
    permissions: (p.permissions && typeof p.permissions === 'object') ? {
      canStart: p.permissions.canStart !== false,
      canShare: p.permissions.canShare !== false,
      canManage: p.permissions.canManage !== false,
    } : { canStart: true, canShare: true, canManage: true },
    /* FS-PROJROOM 2026-12-21: project workspace room data */
    announcements: Array.isArray(p.announcements) ? p.announcements.filter(a => a && typeof a.text === 'string').slice(-100).map(a => ({
      id: String(a.id || '').slice(0, 64), text: String(a.text).slice(0, 2000),
      author: String(a.author || '').slice(0, 60),
      authorEmail: String(a.authorEmail || '').trim().toLowerCase().slice(0, 120),
      createdAt: typeof a.createdAt === 'number' ? a.createdAt : Date.now(),
    })) : [],
    activity: Array.isArray(p.activity) ? p.activity.filter(a => a && typeof a.kind === 'string').slice(-300).map(a => ({
      id: String(a.id || '').slice(0, 64), kind: String(a.kind).slice(0, 32),
      text: String(a.text || '').slice(0, 300), by: String(a.by || '').slice(0, 60),
      byEmail: String(a.byEmail || '').trim().toLowerCase().slice(0, 120),
      at: typeof a.at === 'number' ? a.at : Date.now(),
    })) : [],
    workSessions: Array.isArray(p.workSessions) ? p.workSessions.filter(w => w && typeof w.email === 'string').slice(-500).map(w => ({
      id: String(w.id || '').slice(0, 64),
      email: String(w.email).trim().toLowerCase().slice(0, 120),
      name: String(w.name || '').slice(0, 60),
      state: ['working', 'break', 'done'].includes(w.state) ? w.state : 'done',
      startedAt: typeof w.startedAt === 'number' ? w.startedAt : Date.now(),
      endedAt: typeof w.endedAt === 'number' ? w.endedAt : 0,
      workSec: Math.max(0, Math.round(Number(w.workSec) || 0)),
      breakSec: Math.max(0, Math.round(Number(w.breakSec) || 0)),
      segStart: typeof w.segStart === 'number' ? w.segStart : 0,
    })) : [],
    files: Array.isArray(p.files) ? p.files.filter(f => f && typeof f.id === 'string' && typeof f.name === 'string').map(f => ({
      id: String(f.id).slice(0, 64), name: String(f.name).slice(0, 200),
      size: typeof f.size === 'number' ? f.size : 0,
      type: typeof f.type === 'string' ? f.type.slice(0, 120) : '',
      projectId: String(f.projectId || p.id).slice(0, 64),
      uploader: typeof f.uploader === 'string' ? f.uploader.slice(0, 60) : '',
      uploaderEmail: typeof f.uploaderEmail === 'string' ? f.uploaderEmail.slice(0, 120) : '',
      kind: f.kind === 'recording' ? 'recording' : '',
      createdAt: typeof f.createdAt === 'number' ? f.createdAt : Date.now(),
      url: '/api/files/' + String(f.id).slice(0, 64),
    })) : [],
  };
}
function loadWorkspace() {
  try {
    const raw = fs.readFileSync(WORKSPACE_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.projects)) return emptyWorkspace();
    return { version: 1, projects: parsed.projects.map(normaliseProject).filter(Boolean),
             accounts: Array.isArray(parsed.accounts) ? parsed.accounts.map(normaliseAccount).filter(Boolean) : [],
             plan: normalisePlan(parsed.plan) };
  } catch (e) { return emptyWorkspace(); }
}
function saveWorkspace(ws) {
  const clean = { version: 1, projects: (ws.projects || []).map(normaliseProject).filter(Boolean),
                  accounts: Array.isArray(ws.accounts) ? ws.accounts.map(normaliseAccount).filter(Boolean) : [],
                  plan: normalisePlan(ws.plan) };
  const tmp = WORKSPACE_FILE + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(clean), 'utf-8');
  fs.renameSync(tmp, WORKSPACE_FILE);
  return clean;
}

/* FS-REC-PRIVACY 2026-12-20 (Hasan): recordings old+new are manager-only.
   Ordinary members never receive recording metadata/URLs and direct file
   access is denied server-side. Allowed: owner/system manager, project
   owner/manager, or the responsible recorder. Identity is the saved
   profile email (no password login yet — UI says so honestly). */
function reqEmail(req, url) {
  const h = String((req.headers && req.headers['x-tfs-email']) || '').trim().toLowerCase();
  const q = String(url.searchParams.get('as') || '').trim().toLowerCase();
  return (h || q).slice(0, 120);
}
function accountFor(ws, email) {
  if (!email) return null;
  return (ws.accounts || []).find(a => String(a.email || '').toLowerCase() === email) || null;
}
function isSystemManager(ws, email) {
  const a = accountFor(ws, email);
  return !!a && (a.role === 'owner' || a.role === 'manager');
}
function isProjectManager(proj, email) {
  if (!proj || !email) return false;
  return (proj.members || []).some(m => String(m.email || '').toLowerCase() === email &&
    (m.role === 'owner' || m.role === 'manager'));
}

/* ---------- FS-AUTH 2026-12-22: real login for workspace/settings ----------
   Guest meeting stays name+email only. Workspace/projects/files/recordings
   require a session (cookie fs_session or Bearer token). Passwords scrypt-
   hashed with per-user salt; session tokens stored hashed. First account
   (only when none exist) = owner/manager bootstrap. Manager creates member
   accounts with role manager/member. */
function loadAuth(){ try{ const a=JSON.parse(fs.readFileSync(AUTH_FILE,'utf-8'));
  return { users:Array.isArray(a.users)?a.users:[], sessions:Array.isArray(a.sessions)?a.sessions:[] }; }
  catch(e){ return { users:[], sessions:[] }; } }
function saveAuth(a){ const tmp=AUTH_FILE+'.tmp-'+process.pid;
  fs.writeFileSync(tmp, JSON.stringify(a), 'utf-8'); fs.renameSync(tmp, AUTH_FILE); }
function hashPw(pw, salt){ return crypto.scryptSync(String(pw), salt, 64).toString('hex'); }
function publicUser(u){ return u?{ id:u.id, name:u.name, email:u.email, role:u.role,
  roleLabel:u.role==='owner'?'المالك':u.role==='manager'?'مسؤول':'عضو', createdAt:u.createdAt,
  features:(u.features && typeof u.features==='object') ? u.features : {} }:null; }
function isMgrRole(r){ return r==='owner'||r==='manager'; }
function createSession(auth, user){
  const token=crypto.randomBytes(32).toString('hex');
  auth.sessions=auth.sessions.filter(x=>x.exp>Date.now());
  auth.sessions.push({ th:crypto.createHash('sha256').update(token).digest('hex'),
    email:user.email, exp:Date.now()+30*24*3600*1000 });
  saveAuth(auth); return token;
}
function sessionCookie(req, token, clear){
  const https=(req.headers['x-forwarded-proto']||'').includes('https');
  return 'fs_session='+(clear?'':token)+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+(clear?0:30*24*3600)+(https?'; Secure':'');
}
function authUser(req){
  let token='';
  const h=String((req.headers&&req.headers.authorization)||'');
  if(h.startsWith('Bearer ')) token=h.slice(7).trim();
  if(!token){ const c=String((req.headers&&req.headers.cookie)||'');
    const m=c.match(/(?:^|;\s*)fs_session=([A-Za-z0-9]+)/); if(m) token=m[1]; }
  if(!token) return null;
  const th=crypto.createHash('sha256').update(token).digest('hex');
  const auth=loadAuth();
  const sess=auth.sessions.find(x=>x.th===th && x.exp>Date.now());
  if(!sess) return null;
  return auth.users.find(u=>u.email===sess.email)||null;
}
function requireFeature(req,res,user,ws,key,label){
  if (effectiveFeatures(ws,user)[key]) return true;
  sendJson(res,403,{ok:false,planRequired:true,feature:key,
    error:'ميزة «'+label+'» غير مفعّلة لحسابك. اطلب من المالك تفعيلها أو اطلب الترقية.'});
  return false;
}
function requireAuth(req,res){
  const u=authUser(req);
  if(!u){ sendJson(res,403,{ok:false,error:'سجّل الدخول أولًا — مساحات العمل والمشاريع والتسجيلات للتيم المسجّل فقط.',authRequired:true}); return null; }
  return u;
}
/* Keep workspace.accounts role in sync with the AUTH role (single truth). */
function syncAuthAccount(ws,user){
  if(!Array.isArray(ws.accounts)) ws.accounts=[];
  let a=ws.accounts.find(x=>String(x.email||'').toLowerCase()===user.email);
  if(!a){ a={id:user.id,name:user.name,email:user.email,role:user.role,color:'#c9a227',createdAt:user.createdAt,lastSeenAt:Date.now()}; ws.accounts.push(a); }
  else { a.name=user.name; a.role=user.role; a.lastSeenAt=Date.now(); }
  return ws;
}
function loadWsFor(user){ const ws=loadWorkspace(); syncAuthAccount(ws,user); return ws; }
function visibleProject(ws,proj,email){
  if(isSystemManager(ws,email)) return true;
  if(!proj||proj.system||proj.id==='general') return false;
  if((proj.members||[]).some(m=>String(m.email||'').toLowerCase()===email)) return true;
  if((proj.tasks||[]).some(t=>String(t.assigneeEmail||'').toLowerCase()===email)) return true;
  return false;
}
const loginAttempts=new Map();
function loginAllowed(ip){ const now=Date.now();
  const arr=(loginAttempts.get(ip)||[]).filter(t=>now-t<10*60*1000);
  loginAttempts.set(ip,arr); return arr.length<20; }
function loginFailed(ip){ const arr=loginAttempts.get(ip)||[]; arr.push(Date.now()); loginAttempts.set(ip,arr); }

function recordingIds(proj) {
  const ids = new Set();
  (proj.meetings || []).forEach(m => { if (m.recording && m.recording.fileId) ids.add(m.recording.fileId); });
  (proj.files || []).forEach(f => { if (f.kind === 'recording' || /^recording-.*\.(webm|mp4)$/i.test(f.name || '')) ids.add(f.id); });
  return ids;
}
function isRecorderOf(ws, email, rec, file) {
  if (!email) return false;
  if (rec && String(rec.byEmail || '').toLowerCase() === email) return true;
  if (file && String(file.uploaderEmail || '').toLowerCase() === email) return true;
  const a = accountFor(ws, email);
  if (a && rec && rec.by && a.name === rec.by) return true;
  if (a && file && file.uploader && a.name === file.uploader &&
      (file.kind === 'recording' || /^recording-/i.test(file.name || ''))) return true;
  return false;
}
function canAccessRecordingFile(ws, proj, file, email) {
  if (!recordingIds(proj).has(file.id)) return true; /* ordinary file */
  if (isSystemManager(ws, email) || isProjectManager(proj, email)) return true;
  const rec = (proj.meetings || []).map(m => m.recording).find(r => r && r.fileId === file.id) || null;
  return isRecorderOf(ws, email, rec, file);
}
function redactWorkspace(ws, email) {
  const out = JSON.parse(JSON.stringify(ws));
  const sysMgr = isSystemManager(ws, email);
  if (!sysMgr) out.projects = out.projects.filter(proj => visibleProject(ws, proj, email));
  out.projects.forEach(proj => {
    if (sysMgr || isProjectManager(proj, email)) return;
    /* FS-REVIEW: summary + others' review details are manager-only.
       The assignee still sees their own decision/note. */
    proj.summary = '';
    /* FS-AUTH: member sees only own (or unassigned) tasks. */
    proj.tasks = (proj.tasks || []).filter(t => !t.assigneeEmail || t.assigneeEmail === email);
    (proj.tasks || []).forEach(t => {
      if (t.submission && t.submission.review && t.assigneeEmail !== email)
        t.submission.review = null;
    });
    const keep = new Set();
    (proj.meetings || []).forEach(m => {
      if (m.recording && (m.recording.fileId || m.recording.url)) {
        if (isRecorderOf(ws, email, m.recording, null)) { keep.add(m.recording.fileId); }
        else m.recording = { restricted: true };
      }
      const rids = recordingIds(proj);
      m.files = (m.files || []).filter(f => !rids.has(f.id) || keep.has(f.id));
    });
    const rids = recordingIds(proj);
    proj.files = (proj.files || []).filter(f => !rids.has(f.id) || keep.has(f.id) ||
      isRecorderOf(ws, email, null, f));
  });
  return out;
}
/* A member save must never erase recordings/roles they cannot see, and a
   member must never promote themselves. Server merges protected parts
   back from the stored copy unless the poster is a manager. */
function guardWorkspaceSave(existing, incoming, email) {
  incoming.plan = planOf(existing); /* plan changes only via owner /api/plan */
  const sysMgr = isSystemManager(existing, email);
  const hasOwner = (existing.accounts || []).some(a => a.role === 'owner');
  if (!sysMgr) incoming.accounts = JSON.parse(JSON.stringify(existing.accounts || []));
  if (!sysMgr) {
    const exByEmail = {};
    (existing.accounts || []).forEach(a => { exByEmail[String(a.email || '').toLowerCase()] = a; });
    incoming.accounts = (incoming.accounts || []).map(a => {
      const ex = exByEmail[String(a.email || '').toLowerCase()];
      if (ex) return Object.assign({}, a, { role: ex.role });
      return Object.assign({}, a, { role: (!hasOwner && !(existing.accounts || []).length) ? a.role : 'member' });
    });
    (existing.accounts || []).forEach(a => {
      if (!incoming.accounts.some(x => String(x.email || '').toLowerCase() === String(a.email || '').toLowerCase()))
        incoming.accounts.push(a);
    });
  }
  /* FS-PROJROOM: only system manager adds a NEW project (once a manager
     exists); the built-in system project is always allowed. */
  const hasManager = (existing.accounts || []).some(a => a.role === 'owner' || a.role === 'manager');
  if (!sysMgr && hasManager) {
    const exIds = new Set((existing.projects || []).map(p => p.id));
    incoming.projects = (incoming.projects || []).filter(p => exIds.has(p.id));
  }
  const inById = {};
  (incoming.projects || []).forEach(p => { inById[p.id] = p; });
  (existing.projects || []).forEach(ex => {
    const inc = inById[ex.id];
    if (!inc) { if (!sysMgr) incoming.projects.push(ex); return; }
    if (!sysMgr && !visibleProject(existing, ex, email)) {
      incoming.projects[incoming.projects.indexOf(inc)] = JSON.parse(JSON.stringify(ex)); return;
    }
    if (sysMgr || isProjectManager(ex, email)) {
      /* Manager save: still restore a restricted placeholder. */
      (inc.meetings || []).forEach(m => {
        if (m.recording && m.recording.restricted) {
          const old = (ex.meetings || []).find(x => x.id === m.id);
          m.recording = old ? old.recording : null;
        }
      });
      return;
    }
    inc.members = ex.members; inc.permissions = ex.permissions;
    /* FS-PROJROOM: details + announcements are manager/responsible only;
       a member save restores them, and cannot reassign others' tasks. */
    inc.name = ex.name; inc.description = ex.description; inc.color = ex.color;
    inc.announcements = ex.announcements || [];
    inc.status = ex.status; inc.completedAt = ex.completedAt;
    inc.completedBy = ex.completedBy; inc.summary = ex.summary;
    (inc.tasks || []).forEach(t => {
      const old = (ex.tasks || []).find(x => x.id === t.id);
      if (old && old.submission && t.submission &&
          t.submission.status === 'approved' && old.submission.status !== 'approved')
        t.submission = old.submission;
      if (old && old.submission && old.submission.review && t.submission && !t.submission.review)
        t.submission.review = old.submission.review;
    });
    const exTasks = {}; (ex.tasks || []).forEach(t => { exTasks[t.id] = t; });
    inc.tasks = (inc.tasks || []).filter(t => {
      const old = exTasks[t.id];
      if (old) { t.assignee = old.assignee; t.assigneeEmail = old.assigneeEmail;
        t.windowStart = old.windowStart; t.windowEnd = old.windowEnd; t.assignedBy = old.assignedBy; return true; }
      return !t.assigneeEmail || String(t.assigneeEmail).toLowerCase() === email;
    });
    (ex.tasks || []).forEach(t => { if (!inc.tasks.some(x => x.id === t.id)) inc.tasks.push(t); });
    /* Others' work sessions survive a member's stale save. */
    const incSess = new Set((inc.workSessions || []).map(w => w.id));
    (ex.workSessions || []).forEach(w => { if (!incSess.has(w.id)) { inc.workSessions = inc.workSessions || []; inc.workSessions.push(w); } });
    const exRecFiles = (ex.files || []).filter(f => recordingIds(ex).has(f.id));
    const incIds = new Set((inc.files || []).map(f => f.id));
    exRecFiles.forEach(f => { if (!incIds.has(f.id)) inc.files.push(f); });
    (ex.meetings || []).forEach(old => {
      const m = (inc.meetings || []).find(x => x.id === old.id);
      if (m) { if (old.recording) m.recording = old.recording; }
      else if (old.recording) inc.meetings.push(old);
    });
  });
  return incoming;
}
/* ---------- FS-PROJROOM 2026-12-21: project workspace room ---------- */
const projPresence = new Map(); /* projectId -> Map(email -> {name,email,status,at}) */
function presenceListFor(projectId) {
  const m = projPresence.get(projectId); if (!m) return [];
  const cut = Date.now() - 45000, out = [];
  for (const [k, v] of m) { if (v.at < cut) m.delete(k); else out.push(v); }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
function logActivity(proj, kind, text, name, email) {
  proj.activity = proj.activity || [];
  proj.activity.push({ id: 'act' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'),
    kind, text: String(text || '').slice(0, 300), by: String(name || '').slice(0, 60),
    byEmail: String(email || '').toLowerCase(), at: Date.now() });
  if (proj.activity.length > 300) proj.activity = proj.activity.slice(-300);
}
function closeSegment(obj, now) {
  if (!obj.segStart) return;
  const sec = Math.max(0, Math.round((now - obj.segStart) / 1000));
  if (obj.state === 'break' || obj.timerState === 'break') obj.breakSec = (obj.breakSec || 0) + sec;
  else obj.workSec = (obj.workSec || 0) + sec;
  obj.segStart = 0;
}
function safeFileName(name) {
  let n = String(name || 'file').replace(/[\\/\0-\x1f\x7f]/g, '').replace(/\.\./g, '.').trim();
  if (!n || n === '.' || n === '..') n = 'file';
  return n.slice(0, 150);
}
function validId(id) { return typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id); }
function readBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0, tooLarge = false;
    req.on('data', (c) => {
      total += c.length;
      /* Over the limit: keep DRAINING the body (do not store it) and answer
         413 at 'end'. Destroying the socket here would leave the client
         (curl / browser fetch) with an empty reply instead of the Arabic
         error message — verified as a bug on 3 Dec 2026 (curl exit 52). */
      if (total > limitBytes) { tooLarge = true; return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooLarge) reject(new Error('body-too-large'));
      else resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}
/* Minimal multipart parser (no dependency): returns { fields, file } where
 * file = { filename, contentType, data: Buffer } or null. Binary-safe. */
function parseMultipart(buf, boundary) {
  const out = { fields: {}, file: null };
  const bnd = Buffer.from('--' + boundary);
  let pos = buf.indexOf(bnd);
  while (pos !== -1) {
    const headEnd = buf.indexOf(Buffer.from('\r\n\r\n'), pos);
    if (headEnd === -1) break;
    const head = buf.slice(pos, headEnd).toString('utf-8');
    const dataStart = headEnd + 4;
    let next = buf.indexOf(bnd, dataStart);
    if (next === -1) break;
    let dataEnd = next - 2; // strip trailing CRLF before boundary
    if (dataEnd < dataStart) dataEnd = dataStart;
    const data = buf.slice(dataStart, dataEnd);
    const nameM = head.match(/name="([^"]*)"/);
    const fileM = head.match(/filename="([^"]*)"/);
    const typeM = head.match(/Content-Type:\s*([^\r\n;]+)/i);
    if (nameM && fileM && fileM[1]) {
      out.file = { fieldName: nameM[1], filename: fileM[1],
                   contentType: (typeM && typeM[1].trim()) || 'application/octet-stream', data };
    } else if (nameM) {
      out.fields[nameM[1]] = data.toString('utf-8');
    }
    pos = next;
    if (buf[pos + bnd.length] === 45 && buf[pos + bnd.length + 1] === 45) break; // -- at end
  }
  return out;
}
function projectBytes(ws, projectId) {
  const p = ws.projects.find(x => x.id === projectId);
  if (!p) return 0;
  return p.files.reduce((n, f) => n + (f.size || 0), 0);
}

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

const httpServer = http.createServer(async (req, res) => {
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
    /* ---------- FS-AUTH: login gate (workspace/settings only) ---------- */
    if (url.pathname.startsWith('/api/auth/')) {
      const ip = String(req.socket.remoteAddress || '');
      if (url.pathname === '/api/auth/status' && req.method === 'GET') {
        const auth = loadAuth(); const u = authUser(req);
        return sendJson(res, 200, { ok: true, hasAccounts: auth.users.length > 0, user: publicUser(u), plan: planOf(loadWorkspace()), features: u ? effectiveFeatures(loadWorkspace(), u) : null });
      }
      let b = {};
      if (req.method === 'POST') {
        let body; try { body = await readBody(req, 64 * 1024); } catch (e) {
          return sendJson(res, 413, { ok: false, error: 'الطلب كبير جدًا.' }); }
        try { b = JSON.parse(body.toString('utf-8') || '{}'); } catch (e) {
          return sendJson(res, 400, { ok: false, error: 'بيانات غير صالحة.' }); }
      }
      const email = String(b.email || '').trim().toLowerCase().slice(0, 120);
      const pw = String(b.password || '');
      if (url.pathname === '/api/auth/register' && req.method === 'POST') {
        const auth = loadAuth();
        if (auth.users.length) return sendJson(res, 403, { ok: false, error: 'التسجيل العام مغلق. ينشئ المالك أو المسؤول حسابات الفريق من داخل مساحات العمل.' });
        const name = String(b.name || '').trim().slice(0, 60);
        if (name.length < 2 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
          return sendJson(res, 400, { ok: false, error: 'اكتب الاسم وبريدًا صحيحًا.' });
        if (pw.length < 8) return sendJson(res, 400, { ok: false, error: 'كلمة المرور 8 أحرف على الأقل.' });
        const salt = crypto.randomBytes(16).toString('hex');
        const user = { id: 'usr_' + crypto.randomBytes(6).toString('hex'), name, email,
          role: 'owner', salt, hash: hashPw(pw, salt), createdAt: Date.now() };
        auth.users.push(user);
        const token = createSession(auth, user);
        const ws = loadWsFor(user); saveWorkspace(ws);
        res.setHeader('Set-Cookie', sessionCookie(req, token));
        return sendJson(res, 200, { ok: true, user: publicUser(user), token });
      }
      if (url.pathname === '/api/auth/login' && req.method === 'POST') {
        if (!loginAllowed(ip)) return sendJson(res, 429, { ok: false, error: 'محاولات كثيرة — انتظر قليلًا وحاول مجددًا.' });
        const auth = loadAuth();
        const user = auth.users.find(u => u.email === email);
        const ok = user && crypto.timingSafeEqual(Buffer.from(hashPw(pw, user.salt), 'hex'), Buffer.from(user.hash, 'hex'));
        if (!ok) { loginFailed(ip); return sendJson(res, 401, { ok: false, error: 'البريد أو كلمة المرور غير صحيحة.' }); }
        const token = createSession(auth, user);
        const ws = loadWsFor(user); saveWorkspace(ws);
        res.setHeader('Set-Cookie', sessionCookie(req, token));
        return sendJson(res, 200, { ok: true, user: publicUser(user), token });
      }
      if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
        const u = authUser(req);
        if (u) { const auth = loadAuth();
          const h = String(req.headers.authorization || '');
          let token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
          if (!token) { const m = String(req.headers.cookie || '').match(/fs_session=([A-Za-z0-9]+)/); if (m) token = m[1]; }
          const th = crypto.createHash('sha256').update(token).digest('hex');
          auth.sessions = auth.sessions.filter(x => x.th !== th); saveAuth(auth); }
        res.setHeader('Set-Cookie', sessionCookie(req, '', true));
        return sendJson(res, 200, { ok: true });
      }
      if (url.pathname === '/api/auth/me' && req.method === 'GET') {
        const u = requireAuth(req, res); if (!u) return;
        return sendJson(res, 200, { ok: true, user: publicUser(u), features: effectiveFeatures(loadWorkspace(), u) });
      }
      if (url.pathname === '/api/auth/users' && req.method === 'GET') {
        const u = requireAuth(req, res); if (!u) return;
        if (!isMgrRole(u.role)) return sendJson(res, 403, { ok: false, error: 'إدارة حسابات الفريق للمالك والمسؤول فقط.' });
        return sendJson(res, 200, { ok: true, users: loadAuth().users.map(publicUser) });
      }
      /* FS-ROLES: owner is fixed and sole. Only owner grants مسؤول or
         removes a مسؤول; مسؤول manages members only, never the owner. */
      if (url.pathname === '/api/auth/users/role' && req.method === 'POST') {
        const u = requireAuth(req, res); if (!u) return;
        if (u.role !== 'owner') return sendJson(res, 403, { ok: false, error: 'تعيين المسؤولين للمالك فقط.' });
        const auth = loadAuth();
        const target = auth.users.find(x => x.email === email);
        if (!target) return sendJson(res, 404, { ok: false, error: 'الحساب غير موجود.' });
        if (target.role === 'owner') return sendJson(res, 403, { ok: false, error: 'حساب المالك ثابت ولا يتغير دوره.' });
        target.role = b.role === 'manager' ? 'manager' : 'member';
        saveAuth(auth);
        const ws = loadWsFor(target); saveWorkspace(ws);
        return sendJson(res, 200, { ok: true, user: publicUser(target) });
      }
      if (url.pathname === '/api/auth/users/delete' && req.method === 'POST') {
        const u = requireAuth(req, res); if (!u) return;
        if (!isMgrRole(u.role)) return sendJson(res, 403, { ok: false, error: 'حذف الحسابات للمالك والمسؤول فقط.' });
        const auth = loadAuth();
        const target = auth.users.find(x => x.email === email);
        if (!target) return sendJson(res, 404, { ok: false, error: 'الحساب غير موجود.' });
        if (target.role === 'owner') return sendJson(res, 403, { ok: false, error: 'لا يمكن حذف حساب المالك.' });
        if (target.email === u.email) return sendJson(res, 403, { ok: false, error: 'لا يمكن حذف حسابك بنفسك.' });
        if (u.role !== 'owner' && target.role === 'manager')
          return sendJson(res, 403, { ok: false, error: 'حذف حساب مسؤول للمالك فقط.' });
        auth.users = auth.users.filter(x => x.email !== email);
        auth.sessions = auth.sessions.filter(x => x.email !== email);
        saveAuth(auth);
        return sendJson(res, 200, { ok: true });
      }
      if (url.pathname === '/api/auth/users' && req.method === 'POST') {
        const u = requireAuth(req, res); if (!u) return;
        if (!isMgrRole(u.role)) return sendJson(res, 403, { ok: false, error: 'إنشاء حسابات الفريق للمالك والمسؤول فقط.' });
        const name = String(b.name || '').trim().slice(0, 60);
        const role = b.role === 'manager' ? 'manager' : 'member';
        if (role === 'manager' && u.role !== 'owner')
          return sendJson(res, 403, { ok: false, error: 'تعيين مسؤول جديد للمالك فقط. يمكنك إنشاء حساب عضو.' });
        if (name.length < 2 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
          return sendJson(res, 400, { ok: false, error: 'اكتب اسم العضو وبريدًا صحيحًا.' });
        if (pw.length < 8) return sendJson(res, 400, { ok: false, error: 'كلمة مرور العضو 8 أحرف على الأقل. سلّمها إليه ليغيّرها لاحقًا.' });
        const auth = loadAuth();
        if (auth.users.some(x => x.email === email))
          return sendJson(res, 409, { ok: false, error: 'يوجد حساب بهذا البريد من قبل.' });
        const salt = crypto.randomBytes(16).toString('hex');
        const user = { id: 'usr_' + crypto.randomBytes(6).toString('hex'), name, email,
          role, salt, hash: hashPw(pw, salt), createdAt: Date.now() };
        auth.users.push(user); saveAuth(auth);
        const ws = loadWsFor(user); saveWorkspace(ws);
        return sendJson(res, 200, { ok: true, user: publicUser(user) });
      }
      if (url.pathname === '/api/auth/users/features' && req.method === 'POST') {
        const u = requireAuth(req, res); if (!u) return;
        if (!isMgrRole(u.role)) return sendJson(res, 403, { ok: false, error: 'ضبط ميزات الحسابات للمالك والمسؤول فقط.' });
        const auth = loadAuth();
        const target = auth.users.find(x => x.email === email);
        if (!target) return sendJson(res, 404, { ok: false, error: 'الحساب غير موجود.' });
        if (target.role === 'owner' && u.role !== 'owner')
          return sendJson(res, 403, { ok: false, error: 'لا يمكن تغيير ميزات حساب المالك.' });
        const incoming = (b.features && typeof b.features === 'object') ? b.features : {};
        if (typeof incoming.whiteLabel === 'boolean' && u.role !== 'owner')
          return sendJson(res, 403, { ok: false, error: 'ميزة النسخة الخاصة للمالك فقط.' });
        target.features = target.features || {};
        FEATURE_KEYS.forEach(k => {
          if (incoming[k] === null) delete target.features[k];
          else if (typeof incoming[k] === 'boolean') target.features[k] = incoming[k];
        });
        saveAuth(auth);
        return sendJson(res, 200, { ok: true, user: publicUser(target),
          features: effectiveFeatures(loadWorkspace(), target) });
      }
      return sendJson(res, 404, { ok: false, error: 'غير موجود.' });
    }
    /* FS-PLAN: upgrade page data + owner control of plan/limits. */
    if (url.pathname === '/api/plan' && req.method === 'GET') {
      const u = requireAuth(req, res); if (!u) return;
      const ws = loadWsFor(u);
      const usage = { projects: ws.projects.filter(x => !x.system).length,
        users: loadAuth().users.length,
        recordings: ws.projects.reduce((n, x) => n + recordingIds(x).size, 0),
        tasks: ws.projects.reduce((n, x) => n + (x.tasks || []).length, 0) };
      return sendJson(res, 200, { ok: true, plan: planOf(ws), presets: PLAN_PRESETS, usage });
    }
    if (url.pathname === '/api/plan' && req.method === 'POST') {
      const u = requireAuth(req, res); if (!u) return;
      if (u.role !== 'owner') return sendJson(res, 403, { ok: false, error: 'التحكم في الخطة والحدود للمالك فقط.' });
      let body; try { body = await readBody(req, 64 * 1024); } catch (e) {
        return sendJson(res, 413, { ok: false, error: 'الطلب كبير جدًا.' }); }
      let b; try { b = JSON.parse(body.toString('utf-8') || '{}'); } catch (e) {
        return sendJson(res, 400, { ok: false, error: 'بيانات غير صالحة.' }); }
      const ws = loadWsFor(u);
      const tier = b.tier === 'free' ? 'free' : 'pro';
      const lim = b.limits || PLAN_PRESETS[tier];
      if (lim.features) { lim.recording = !!lim.features.recording; lim.tasksReview = !!lim.features.tasksReview; }
      ws.plan = normalisePlan({ tier, limits: lim });
      const saved = saveWorkspace(ws);
      return sendJson(res, 200, { ok: true, plan: planOf(saved) });
    }
    /* FS-RECORDINGS-PAGE 2026-12-27: all recordings in one place,
       owner/manager only. Metadata only here; file bytes via /api/files. */
    if (url.pathname === '/api/recordings' && req.method === 'GET') {
      const u = requireAuth(req, res); if (!u) return;
      if (!isMgrRole(u.role)) return sendJson(res, 403, { ok:false, error:'التسجيلات للمالك والمسؤول فقط.' });
      const ws = loadWsFor(u); const out=[];
      ws.projects.forEach(p=>{
        const byFile={};
        (p.meetings||[]).forEach(m=>{ if(m.recording&&m.recording.fileId) byFile[m.recording.fileId]=m.recording; });
        (p.files||[]).forEach(f=>{
          if(f.kind!=='recording' && !/^recording-/i.test(f.name||'')) return;
          const r=byFile[f.id]||{};
          out.push({fileId:f.id,name:f.name,size:f.size||r.size||0,createdAt:f.createdAt||r.startedAt||0,
            durationSec:r.durationSec||0,by:r.by||f.uploader||'',projectId:p.id,
            projectName:p.system?'اجتماع مستقل':(p.name||''),url:'/api/files/'+f.id});
        });
      });
      out.sort((a,b)=>b.createdAt-a.createdAt);
      return sendJson(res,200,{ok:true,recordings:out,count:out.length,
        totalBytes:out.reduce((n,x)=>n+(x.size||0),0)});
    }
    /* ---------- FS-BATCH2: Workspace + Files API (FS-AUTH gated) ---------- */
    if (url.pathname === '/api/workspace' && req.method === 'GET') {
      const u = requireAuth(req, res); if (!u) return;
      const ws0 = loadWsFor(u);
      if (!requireFeature(req,res,u,ws0,'workspace','مساحات العمل')) return;
      return sendJson(res, 200, { ok: true, user: publicUser(u), features: effectiveFeatures(ws0,u), workspace: redactWorkspace(ws0, u.email) });
    }
    if (url.pathname === '/api/workspace' && req.method === 'POST') {
      const u = requireAuth(req, res); if (!u) return;
      let body;
      try { body = await readBody(req, 5 * 1024 * 1024); } catch (e) {
        return sendJson(res, 413, { ok: false, error: 'البيانات كبيرة جدًا — حد مساحة العمل 5MB.' });
      }
      let parsed;
      try { parsed = JSON.parse(body.toString('utf-8')); } catch (e) {
        return sendJson(res, 400, { ok: false, error: 'بيانات غير صالحة — أرسل JSON صحيح.' });
      }
      const ws = { version: 1, projects: Array.isArray(parsed.projects) ? parsed.projects : (parsed.workspace && Array.isArray(parsed.workspace.projects) ? parsed.workspace.projects : []),
                   accounts: Array.isArray(parsed.accounts) ? parsed.accounts : (parsed.workspace && Array.isArray(parsed.workspace.accounts) ? parsed.workspace.accounts : []) };
      const email = u.email;
      const existingWs = loadWsFor(u);
      const plan = planOf(existingWs);
      if (plan.limits.projects > 0) {
        const before = existingWs.projects.filter(x => !x.system).length;
        const after = ws.projects.filter(x => x && !x.system).length;
        if (after > plan.limits.projects && after > before)
          return sendJson(res, 403, { ok: false, planRequired: true,
            error: 'وصلت إلى حد المشاريع في الخطة المجانية (' + plan.limits.projects + '). اطلب الترقية إلى الخطة الاحترافية لإضافة مشاريع أكثر.' });
      }
      const guarded = guardWorkspaceSave(existingWs, ws, email);
      syncAuthAccount(guarded, u);
      const saved = saveWorkspace(guarded);
      return sendJson(res, 200, { ok: true, workspace: redactWorkspace(saved, email) });
    }
    /* FS-PROJROOM: presence heartbeat + work/task/announcement actions.
       Server-authoritative timers; manager gate for announcements,
       assigning tasks to others, and editing project details. */
    /* FS-REVIEW: private Manager Review data — manager/responsible only.
       Structured export shape for a future tasks-system link. */
    const reviewRoute = url.pathname.match(/^\/api\/projects\/([A-Za-z0-9_-]{1,64})\/review$/);
    if (reviewRoute && req.method === 'GET') {
      const u = requireAuth(req, res); if (!u) return;
      const ws = loadWsFor(u);
      const proj = ws.projects.find(x => x.id === reviewRoute[1]);
      if (!proj) return sendJson(res, 404, { ok: false, error: 'المشروع غير موجود.' });
      const email = u.email;
      if (!effectiveFeatures(ws,u).tasksReview)
        return sendJson(res, 403, { ok: false, planRequired: true, error: 'مراجعة المهام متاحة في الخطة الاحترافية. اطلب الترقية لتفعيلها.' });
      if (!isSystemManager(ws, email) && !isProjectManager(proj, email))
        return sendJson(res, 403, { ok: false, error: 'قسم مراجعة المهام خاص بالمالك والمسؤول فقط.' });
      const perPerson = {};
      (proj.workSessions || []).forEach(w => {
        const k = w.email;
        perPerson[k] = perPerson[k] || { email: k, name: w.name, workSec: 0, breakSec: 0, sessions: 0 };
        perPerson[k].workSec += w.workSec || 0; perPerson[k].breakSec += w.breakSec || 0; perPerson[k].sessions++;
      });
      return sendJson(res, 200, { ok: true, review: {
        schema: 'future-shield-project-review/v1', exportedAt: Date.now(),
        project: { id: proj.id, name: proj.name, status: proj.status || 'active',
          completedAt: proj.completedAt || 0, completedBy: proj.completedBy || '', summary: proj.summary || '' },
        tasks: (proj.tasks || []).map(t => ({ id: t.id, title: t.title,
          assignee: t.assignee, assigneeEmail: t.assigneeEmail, status: t.status,
          progress: t.progress || 0, workSec: t.workSec || 0, breakSec: t.breakSec || 0,
          windowStart: t.windowStart || '', windowEnd: t.windowEnd || '',
          submission: t.submission || null })),
        perPerson: Object.values(perPerson),
        activity: proj.activity || [],
      } });
    }
    const projRoute = url.pathname.match(/^\/api\/projects\/([A-Za-z0-9_-]{1,64})\/(presence|action)$/);
    if (projRoute && req.method === 'POST') {
      const projectId = projRoute[1];
      let body;
      try { body = await readBody(req, 256 * 1024); } catch (e) {
        return sendJson(res, 413, { ok: false, error: 'الطلب كبير جدًا.' });
      }
      let b; try { b = JSON.parse(body.toString('utf-8')); } catch (e) {
        return sendJson(res, 400, { ok: false, error: 'بيانات غير صالحة.' });
      }
      const u = requireAuth(req, res); if (!u) return;
      const email = u.email;
      const name = u.name;
      if (projRoute[2] === 'presence') {
        const _ws = loadWsFor(u); const _p = _ws.projects.find(x => x.id === projectId);
        if (!_p) return sendJson(res, 404, { ok: false, error: 'المشروع غير موجود.' });
        if (!visibleProject(_ws, _p, email)) return sendJson(res, 403, { ok: false, error: 'هذا المشروع ليس من مشاريعك.' });
        const status = ['working', 'break', 'meeting', 'here'].includes(b.status) ? b.status : 'here';
        if (!projPresence.has(projectId)) projPresence.set(projectId, new Map());
        if (b.leave) projPresence.get(projectId).delete(email);
        else projPresence.get(projectId).set(email, { name, email, status, at: Date.now() });
        return sendJson(res, 200, { ok: true, presence: presenceListFor(projectId) });
      }
      const ws = loadWsFor(u);
      const proj = ws.projects.find(x => x.id === projectId);
      if (!proj) return sendJson(res, 404, { ok: false, error: 'المشروع غير موجود.' });
      if (!visibleProject(ws, proj, email)) return sendJson(res, 403, { ok: false, error: 'هذا المشروع ليس من مشاريعك.' });
      const mgr = isSystemManager(ws, email) || isProjectManager(proj, email);
      const now = Date.now(), act = String(b.action || '');
      const openSess = () => (proj.workSessions || []).find(w => w.email === email && w.state !== 'done');
      if (act === 'work-start') {
        if (openSess()) return sendJson(res, 409, { ok: false, error: 'لديك جلسة عمل مفتوحة من قبل في هذا المشروع.' });
        proj.workSessions = proj.workSessions || [];
        proj.workSessions.push({ id: 'ws' + now.toString(36) + crypto.randomBytes(3).toString('hex'),
          email, name, state: 'working', startedAt: now, endedAt: 0, workSec: 0, breakSec: 0, segStart: now });
        logActivity(proj, 'work-started', 'بدأ العمل', name, email);
      } else if (act === 'work-break' || act === 'work-resume' || act === 'work-finish') {
        const sess = openSess();
        if (!sess) return sendJson(res, 409, { ok: false, error: 'لا توجد جلسة عمل مفتوحة — ابدأ العمل أولًا.' });
        closeSegment(sess, now);
        if (act === 'work-break') { sess.state = 'break'; sess.segStart = now; logActivity(proj, 'work-break', 'استراحة', name, email); }
        else if (act === 'work-resume') { sess.state = 'working'; sess.segStart = now; logActivity(proj, 'work-resumed', 'عاد إلى العمل', name, email); }
        else { sess.state = 'done'; sess.endedAt = now; logActivity(proj, 'work-finished', 'أنهى العمل (' + Math.round(sess.workSec / 60) + ' دقيقة عمل)', name, email); }
      } else if (act === 'announce') {
        if (!mgr) return sendJson(res, 403, { ok: false, error: 'الإعلانات والتحديثات للمالك والمسؤول فقط.' });
        const text = String(b.text || '').trim().slice(0, 2000);
        if (!text) return sendJson(res, 400, { ok: false, error: 'اكتب نص الإعلان.' });
        proj.announcements = proj.announcements || [];
        proj.announcements.push({ id: 'ann' + now.toString(36) + crypto.randomBytes(3).toString('hex'),
          text, author: name, authorEmail: email, createdAt: now });
        logActivity(proj, 'announcement', text.slice(0, 120), name, email);
      } else if (act === 'edit-details') {
        if (!mgr) return sendJson(res, 403, { ok: false, error: 'تعديل تفاصيل المشروع للمالك والمسؤول فقط.' });
        if (typeof b.name === 'string' && b.name.trim().length >= 2) proj.name = b.name.trim().slice(0, 120);
        if (typeof b.description === 'string') proj.description = b.description.slice(0, 500);
        logActivity(proj, 'details', 'عدّل تفاصيل المشروع', name, email);
      } else if (act === 'task-assign') {
        const toEmail = String(b.assigneeEmail || '').trim().toLowerCase().slice(0, 120);
        if (toEmail && toEmail !== email && !mgr)
          return sendJson(res, 403, { ok: false, error: 'إسناد مهمة لشخص آخر للمالك والمسؤول فقط.' });
        const title = String(b.title || '').trim().slice(0, 200);
        if (title.length < 2) return sendJson(res, 400, { ok: false, error: 'اكتب عنوان المهمة.' });
        proj.tasks = proj.tasks || [];
        proj.tasks.push({ id: 'tsk_' + now.toString(36) + crypto.randomBytes(3).toString('hex'),
          title, details: String(b.details || '').slice(0, 1000),
          assignee: String(b.assignee || '').slice(0, 60), assigneeEmail: toEmail || email,
          status: 'todo', due: String(b.windowEnd || '').slice(0, 10), createdAt: now,
          windowStart: String(b.windowStart || '').slice(0, 16),
          windowEnd: String(b.windowEnd || '').slice(0, 16),
          progress: 0, notes: '', assignedBy: name,
          timerState: 'idle', workSec: 0, breakSec: 0, segStart: 0, finishedAt: 0 });
        logActivity(proj, 'task-assigned', 'مهمة: ' + title + (b.assignee ? ' ← ' + String(b.assignee).slice(0, 60) : ''), name, email);
      } else if (act.startsWith('task-') && act !== 'task-submit' && act !== 'task-review') {
        const t = (proj.tasks || []).find(x => x.id === String(b.taskId || ''));
        if (!t) return sendJson(res, 404, { ok: false, error: 'المهمة غير موجودة.' });
        const mine = !t.assigneeEmail || t.assigneeEmail === email;
        if (!mine && !mgr) return sendJson(res, 403, { ok: false, error: 'هذه المهمة مسندة لشخص آخر.' });
        if (act === 'task-start' || act === 'task-resume') {
          if (t.timerState === 'working') return sendJson(res, 409, { ok: false, error: 'مؤقّت المهمة يعمل أصلًا.' });
          closeSegment(t, now); t.timerState = 'working'; t.segStart = now; t.status = 'doing';
          logActivity(proj, 'task-started', 'بدأ مهمة: ' + t.title, name, email);
        } else if (act === 'task-break') {
          closeSegment(t, now); t.timerState = 'break'; t.segStart = now;
          logActivity(proj, 'task-break', 'استراحة من مهمة: ' + t.title, name, email);
        } else if (act === 'task-finish') {
          closeSegment(t, now); t.timerState = 'done'; t.finishedAt = now;
          t.progress = Math.max(0, Math.min(100, Math.round(Number(b.progress == null ? 100 : b.progress) || 0)));
          if (t.progress >= 100) t.status = 'done';
          if (typeof b.notes === 'string') t.notes = b.notes.slice(0, 2000);
          logActivity(proj, 'task-finished', 'أنهى مهمة: ' + t.title + ' (' + t.progress + '٪)', name, email);
        } else if (act === 'task-progress') {
          t.progress = Math.max(0, Math.min(100, Math.round(Number(b.progress) || 0)));
          if (typeof b.notes === 'string') t.notes = b.notes.slice(0, 2000);
          if (['todo', 'doing', 'done'].includes(b.status)) t.status = b.status;
          if (t.progress >= 100) t.status = 'done';
          logActivity(proj, 'task-progress', 'تقدّم مهمة: ' + t.title + ' (' + t.progress + '٪)', name, email);
        } else return sendJson(res, 400, { ok: false, error: 'إجراء غير معروف.' });
      } else if (act === 'task-submit') {
        const t = (proj.tasks || []).find(x => x.id === String(b.taskId || ''));
        if (!t) return sendJson(res, 404, { ok: false, error: 'المهمة غير موجودة.' });
        if (t.assigneeEmail && t.assigneeEmail !== email && !mgr)
          return sendJson(res, 403, { ok: false, error: 'هذه المهمة مسندة لشخص آخر.' });
        closeSegment(t, now);
        if (t.timerState === 'working' || t.timerState === 'break') t.timerState = 'done';
        t.progress = Math.max(0, Math.min(100, Math.round(Number(b.progress == null ? t.progress : b.progress) || 0)));
        if (typeof b.notes === 'string' && b.notes.trim()) t.notes = b.notes.slice(0, 2000);
        const fileIds = Array.isArray(b.fileIds) ? b.fileIds.slice(0, 20) : [];
        const rids = recordingIds(proj);
        const files = (proj.files || []).filter(f => fileIds.includes(f.id) && !rids.has(f.id))
          .map(f => ({ id: f.id, name: f.name }));
        const links = Array.isArray(b.links) ? b.links.filter(u => typeof u === 'string' && /^https?:\/\//i.test(u.trim())).slice(0, 20) : [];
        t.submission = { status: 'submitted', submittedAt: now, by: name, byEmail: email,
          workSec: t.workSec || 0, breakSec: t.breakSec || 0, progress: t.progress,
          notes: String(b.submitNotes || t.notes || '').slice(0, 4000), files, links, review: null };
        t.status = t.progress >= 100 ? 'done' : 'doing';
        logActivity(proj, 'task-submitted', 'أرسل مهمة للمراجعة: ' + t.title + ' (' + t.progress + '٪، ' + Math.round((t.workSec || 0) / 60) + ' دقيقة)', name, email);
      } else if (act === 'task-review') {
        if (!effectiveFeatures(ws,u).tasksReview)
          return sendJson(res, 403, { ok: false, planRequired: true, error: 'مراجعة المهام متاحة في الخطة الاحترافية. اطلب الترقية لتفعيلها.' });
        if (!mgr) return sendJson(res, 403, { ok: false, error: 'مراجعة المهام للمالك والمسؤول فقط.' });
        const t = (proj.tasks || []).find(x => x.id === String(b.taskId || ''));
        if (!t || !t.submission) return sendJson(res, 404, { ok: false, error: 'لا توجد مهمة مرسلة للمراجعة.' });
        const decision = b.decision === 'approved' ? 'approved' : b.decision === 'changes-requested' ? 'changes-requested' : '';
        if (!decision) return sendJson(res, 400, { ok: false, error: 'اختر اعتماد أو طلب تعديل.' });
        t.submission.status = decision;
        t.submission.review = { decision, note: String(b.note || '').slice(0, 2000),
          accuracy: Math.max(0, Math.min(5, Math.round(Number(b.accuracy) || 0))),
          quality: Math.max(0, Math.min(5, Math.round(Number(b.quality) || 0))),
          by: name, byEmail: email, at: now };
        if (decision === 'approved') { t.status = 'done'; t.progress = 100; t.timerState = 'done'; }
        else { t.status = 'doing'; t.timerState = 'idle'; t.segStart = 0; }
        logActivity(proj, 'task-reviewed', (decision === 'approved' ? 'اعتمد مهمة: ' : 'طلب تعديل مهمة: ') + t.title, name, email);
      } else if (act === 'project-complete') {
        if (!mgr) return sendJson(res, 403, { ok: false, error: 'إكمال/تسليم/أرشفة المشروع للمالك والمسؤول فقط.' });
        const st = ['complete', 'delivered', 'archived', 'active'].includes(b.status) ? b.status : '';
        if (!st) return sendJson(res, 400, { ok: false, error: 'اختر حالة المشروع.' });
        proj.status = st;
        proj.completedAt = st === 'active' ? 0 : now;
        proj.completedBy = st === 'active' ? '' : name;
        if (typeof b.summary === 'string') proj.summary = b.summary.slice(0, 8000);
        logActivity(proj, 'project-status', 'حالة المشروع: ' + st, name, email);
      } else if (act === 'log') {
        const kind = ['file', 'meeting', 'update'].includes(b.kind) ? b.kind : 'update';
        logActivity(proj, kind, String(b.text || '').slice(0, 300), name, email);
      } else return sendJson(res, 400, { ok: false, error: 'إجراء غير معروف.' });
      proj.updatedAt = now;
      const saved = saveWorkspace(ws);
      const out = redactWorkspace(saved, email).projects.find(x => x.id === projectId);
      return sendJson(res, 200, { ok: true, project: out, presence: presenceListFor(projectId) });
    }
    if (url.pathname === '/api/files' && req.method === 'POST') {
      const u = requireAuth(req, res); if (!u) return;
      const ct = req.headers['content-type'] || '';
      const bm = ct.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
      if (!bm) return sendJson(res, 400, { ok: false, error: 'أرسل الملف بصيغة multipart/form-data.' });
      let body;
      try { body = await readBody(req, 41 * 1024 * 1024); } catch (e) {
        return sendJson(res, 413, { ok: false, error: 'الملف كبير جدًا — الحد الأقصى 10MB لكل ملف.' });
      }
      const parts = parseMultipart(body, (bm[1] || bm[2]).trim());
      const projectId = String(parts.fields.projectId || '').slice(0, 64);
      const uploader = u.name;
      const uploaderEmail = u.email;
      const fileKind = parts.fields.kind === 'recording' ? 'recording' : '';
      if (!validId(projectId)) return sendJson(res, 400, { ok: false, error: 'معرّف المشروع غير صالح.' });
      if (!parts.file || !parts.file.data || parts.file.data.length === 0) {
        return sendJson(res, 400, { ok: false, error: 'لم يصل أي ملف — حاول مرة أخرى.' });
      }
      const origName = safeFileName(parts.file.filename);
      const ext = path.extname(origName).toLowerCase();
      const fileCap = (ext === '.webm' || ext === '.mp4') ? 40 * 1024 * 1024 : MAX_FILE_BYTES;
      if (parts.file.data.length > fileCap) {
        return sendJson(res, 413, { ok: false, error: 'الملف أكبر من الحد الأقصى (' + Math.round(fileCap / 1024 / 1024) + 'MB).' });
      }
      if (!ALLOWED_EXTS[ext]) {
        return sendJson(res, 400, { ok: false, error: 'نوع الملف غير مسموح: ' + (ext || 'بدون امتداد') + ' — المسموح: صور، PDF، Word، Excel، PowerPoint، نص، ZIP. الملفات التنفيذية (.exe وغيرها) محظورة.' });
      }
      const ws = loadWsFor(u);
      if ((fileKind === 'recording' || /^recording-.*\.(webm|mp4)$/i.test(origName)) && !effectiveFeatures(ws,u).recording)
        return sendJson(res, 403, { ok: false, planRequired: true, error: 'تسجيل الاجتماعات متاح في الخطة الاحترافية. اطلب الترقية لتفعيله.' });
      let proj = ws.projects.find(x => x.id === projectId);
      if (!proj && projectId === 'general' && isMgrRole(u.role)) {
        proj = { id:'general', name:'ملفات الاجتماعات', description:'تسجيلات الاجتماعات المستقلة', color:'gold', system:true,
          createdAt:Date.now(), createdBy:'النظام', updatedAt:Date.now(), tasks:[], notes:[], links:[], files:[], meetings:[], members:[],
          permissions:{canStart:true,canShare:true,canManage:true} };
        ws.projects.unshift(proj);
      }
      if (!proj) return sendJson(res, 404, { ok: false, error: 'المشروع غير موجود.' });
      if (!visibleProject(ws, proj, u.email) && !(proj.system && isMgrRole(u.role)))
        return sendJson(res, 403, { ok: false, error: 'هذا المشروع ليس من مشاريعك.' });
      if (proj.files.length >= MAX_FILES_PER_PROJECT) {
        return sendJson(res, 413, { ok: false, error: 'وصل المشروع للحد الأقصى: 20 ملفًا. احذف ملفًا قديمًا لإضافة ملف جديد.' });
      }
      if (projectBytes(ws, projectId) + parts.file.data.length > MAX_PROJECT_BYTES) {
        return sendJson(res, 413, { ok: false, error: 'وصل المشروع للحد الأقصى: 50MB إجمالي. احذف ملفات قديمة لإضافة ملف جديد.' });
      }
      const fileId = 'f' + Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
      const storedName = fileId + '-' + origName;
      const projDir = path.join(UPLOADS_DIR, projectId);
      try { fs.mkdirSync(projDir, { recursive: true }); } catch (e) {}
      fs.writeFileSync(path.join(projDir, storedName), parts.file.data);
      const meta = { id: fileId, name: origName, size: parts.file.data.length,
        type: ALLOWED_EXTS[ext], projectId, uploader, uploaderEmail,
        kind: (fileKind === 'recording' || /^recording-.*\.(webm|mp4)$/i.test(origName)) ? 'recording' : '',
        createdAt: Date.now(), url: '/api/files/' + fileId };
      proj.files.push(meta);
      proj.updatedAt = Date.now();
      saveWorkspace(ws);
      return sendJson(res, 200, { ok: true, file: meta });
    }
    if (url.pathname.startsWith('/api/files/') && req.method === 'GET') {
      const u = requireAuth(req, res); if (!u) return;
      const fileId = decodeURIComponent(url.pathname.slice('/api/files/'.length)).split('/')[0];
      if (!validId(fileId)) return sendJson(res, 400, { ok: false, error: 'معرّف ملف غير صالح.' });
      const ws = loadWsFor(u);
      let found = null, proj = null;
      for (const p of ws.projects) { const f = p.files.find(x => x.id === fileId); if (f) { found = f; proj = p; break; } }
      if (!found) return sendJson(res, 404, { ok: false, error: 'الملف غير موجود.' });
      if (!visibleProject(ws, proj, u.email) && !isMgrRole(u.role))
        return sendJson(res, 403, { ok: false, error: 'هذا الملف ليس من مشاريعك.' });
      if (!canAccessRecordingFile(ws, proj, found, u.email))
        return sendJson(res, 403, { ok: false, error: 'التسجيلات للمدير والمسؤول عنها فقط.' });
      if (!validId(proj.id)) return sendJson(res, 404, { ok: false, error: 'الملف غير موجود.' });
      const dir = path.join(UPLOADS_DIR, proj.id);
      let diskName = null;
      try { diskName = fs.readdirSync(dir).find(n => n.startsWith(fileId + '-')); } catch (e) {}
      if (!diskName) return sendJson(res, 404, { ok: false, error: 'الملف غير موجود على الخادم. قد يكون فُقد عند إعادة النشر (التخزين مؤقت).' });
      const filePath = path.join(dir, diskName);
      const ext = path.extname(found.name).toLowerCase();
      const mime = ALLOWED_EXTS[ext] || 'application/octet-stream';
      const inline = (mime.startsWith('image/') || mime.startsWith('video/') || mime === 'application/pdf' || mime.startsWith('text/')) && url.searchParams.get('download') !== '1';
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Disposition': (inline ? 'inline' : 'attachment') + '; filename*=UTF-8\'\'' + encodeURIComponent(found.name),
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
        'Referrer-Policy': 'no-referrer',
      });
      fs.createReadStream(filePath).pipe(res);
      return;
    }
    if (url.pathname.startsWith('/api/files/') && req.method === 'DELETE') {
      const u = requireAuth(req, res); if (!u) return;
      const fileId = decodeURIComponent(url.pathname.slice('/api/files/'.length)).split('/')[0];
      if (!validId(fileId)) return sendJson(res, 400, { ok: false, error: 'معرّف ملف غير صالح.' });
      const ws = loadWsFor(u);
      let removed = false;
      for (const p of ws.projects) {
        const i = p.files.findIndex(x => x.id === fileId);
        if (i !== -1 && !visibleProject(ws, p, u.email) && !isMgrRole(u.role))
          return sendJson(res, 403, { ok: false, error: 'هذا الملف ليس من مشاريعك.' });
        if (i !== -1 && !canAccessRecordingFile(ws, p, p.files[i], u.email))
          return sendJson(res, 403, { ok: false, error: 'التسجيلات للمدير والمسؤول عنها فقط.' });
        if (i !== -1 && !isMgrRole(u.role) && !isProjectManager(p, u.email) &&
            String(p.files[i].uploaderEmail || '').toLowerCase() !== u.email)
          return sendJson(res, 403, { ok: false, error: 'حذف ملف رفعه غيرك للمدير فقط.' });
        if (i !== -1) {
          p.files.splice(i, 1); p.updatedAt = Date.now(); removed = true;
          if (!validId(p.id)) break;
          try {
            const dir = path.join(UPLOADS_DIR, p.id);
            const diskName = fs.readdirSync(dir).find(n => n.startsWith(fileId + '-'));
            if (diskName) fs.unlinkSync(path.join(dir, diskName));
          } catch (e) {}
          break;
        }
      }
      if (!removed) return sendJson(res, 404, { ok: false, error: 'الملف غير موجود.' });
      saveWorkspace(ws);
      return sendJson(res, 200, { ok: true });
    }
    if (url.pathname.startsWith('/api/workspace/projects/') && req.method === 'DELETE') {
      const u = requireAuth(req, res); if (!u) return;
      const projId = decodeURIComponent(url.pathname.slice('/api/workspace/projects/'.length)).split('/')[0];
      if (!validId(projId)) return sendJson(res, 400, { ok: false, error: 'معرّف مشروع غير صالح.' });
      const ws = loadWsFor(u);
      const i = ws.projects.findIndex(x => x.id === projId);
      if (i === -1) return sendJson(res, 404, { ok: false, error: 'المشروع غير موجود.' });
      if (!isSystemManager(ws, u.email) && !isProjectManager(ws.projects[i], u.email))
        return sendJson(res, 403, { ok: false, error: 'حذف المشروع للمدير فقط.' });
      if (recordingIds(ws.projects[i]).size && !isSystemManager(ws, u.email) &&
          !isProjectManager(ws.projects[i], u.email))
        return sendJson(res, 403, { ok: false, error: 'هذا المشروع فيه تسجيلات — حذفها للمدير فقط.' });
      ws.projects.splice(i, 1);
      saveWorkspace(ws);
      try { fs.rmSync(path.join(UPLOADS_DIR, projId), { recursive: true, force: true }); } catch (e) {}
      return sendJson(res, 200, { ok: true });
    }
    // Static files
    let rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    rel = rel.replace(/\.\./g, '');
    const filePath = path.join(PUBLIC_DIR, rel);
    if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN' });
      return res.end('Not found');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache, must-revalidate',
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
function planParticipants() { try { return Math.min(MAX_PARTICIPANTS, planOf(loadWorkspace()).limits.participants); } catch (e) { return MAX_PARTICIPANTS; } }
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
    if (memberCount(room) >= planParticipants()) {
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
      // FS-BATCH2: same room-project notice as the direct 'joined' path —
      // a waiter admitted by the host also needs the room's project.
      if (room.projectId) w.ws.send(JSON.stringify({ type: 'room-project', projectId: room.projectId }));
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
        ws.send(JSON.stringify({ type: 'error', code: 'rate-limited', message: 'محاولات دخول كثيرة إلى هذه الغرفة. انتظر دقيقة وحاول مرة أخرى.' }));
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
      if (existingRoom && role !== 'companion' && memberCount(existingRoom) >= planParticipants()) {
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
        ws.send(JSON.stringify({ type: 'error', code: 'rate-limited', message: 'محاولات دخول كثيرة إلى هذه الغرفة. انتظر دقيقة وحاول مرة أخرى.' }));
        return;
      }
      const room = getRoom(roomCode);
      if (msg.projectId && typeof msg.projectId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(msg.projectId) && !room.projectId) {
        room.projectId = msg.projectId; // FS-BATCH2: meeting started from a project
      }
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
      // FS-BATCH2: tell the joiner which project this room belongs to, so a
      // teammate who joins by typing the room code (not via "ابدأ اجتماع")
      // still sees the room's files — the server is the source of truth for
      // the room's project, set by the creator's join message above.
      if (room.projectId) ws.send(JSON.stringify({ type: 'room-project', projectId: room.projectId }));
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
    if (['pointer', 'pointer-click', 'draw', 'draw-clear'].includes(relayKind) && email) {
      const acct = loadAuth().users.find(x => x.email === String(email).toLowerCase());
      if (acct && !effectiveFeatures(loadWorkspace(), acct).pointer) {
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'feature-restricted', feature: 'pointer',
          message: 'ميزة المؤشر والنقر غير مفعّلة لحسابك. اطلب من المالك تفعيلها أو اطلب الترقية.' }));
        return;
      }
    }
    if (['pointer', 'pointer-click', 'draw', 'draw-clear', 'chat', 'control-request', 'control-response', 'control-stop', 'screen-state', 'cam-state', 'mic-state', 'hand', 'reaction', 'track-info', 'renegotiate-request', 'file-shared', 'file-deleted', 'office-move', 'recording-state'].includes(relayKind)) {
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
