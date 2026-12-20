/* Future Shield Meeting — branding config (FS-BATCH1-2026-12-03)
 * ================================================================
 * ONE place for the company's identity. The app reads window.FS_BRAND
 * instead of hardcoding "The Future Shield" in every file, so a future
 * company can be added with its own name/logo/colours by changing this
 * one object (later: by an Admin/Manager page that writes it per
 * company — see the roles seam below). The logo itself stays an embedded
 * data URI in index.html: the GitHub connector cannot push binary files,
 * so public/assets/logo.png is not in the repo and must not be referenced
 * as a file until the logo is hosted somewhere the deploy can fetch.
 *
 * FUTURE ROLES SEAM (design only — NOT built in Batch 1):
 *   Owner (The Future Shield — us)
 *     > Company Admin / Manager (runs one company)
 *     > Host (runs one meeting — built in Batch 1, see server.js isHost()
 *       + handleHostCmd() and app.js isHost / host panel)
 *     > Participant
 * Batch 1 builds ONLY the Host layer. A future Admin/Manager page plugs
 * in here: it will create company accounts, enable/disable a company,
 * and set that company's FS_BRAND + its hosts. It must act THROUGH host
 * powers, never around them — the host check in server.js stays the
 * single source of truth for who can mute/kick/admit/end a meeting.
 */
window.FS_BRAND = {
  company: 'The Future Shield',
  short: 'Future Shield',
  tagline: 'اجتماعات شركة The Future Shield — بدون حد زمني',
  website: 'https://www.thefutureshield.com/',
  domain: 'meeting.thefutureshield.com',
  colors: { gold: '#e3c878', goldBright: '#f0d48a', brand: '#38bdf8' },
  /* Original office-lobby template seam: a future copy/white-label company
     changes this one object (office name, welcome line, accent/floor colours)
     and the logo data URI; no admin panel is built yet. */
  office: { name: 'The Future Shield Office', welcomeAr: 'مكتب الشركة على الإنترنت', welcomeEn: 'The company office online', accent: '#d9b45b', floor: '#16263f', table: '#243a5c' },
  /* FS-BATCH1: limits — ONE clear constant per company (Hasan, 3 Dec 2026).
   * maxParticipants: 10 — practical Mesh limit for a 7-8 person team +
   * guests. Above ~10, Mesh (everyone connects to everyone) gets heavy
   * and tiles get tiny; 20+ people later needs an SFU (LiveKit/mediasoup),
   * a later phase, NOT Batch 1. The server enforces the same 10 in
   * server.js MAX_PARTICIPANTS; keep the two in sync until the server
   * serves this config per company. */
  limits: { maxParticipants: 10 },
  logoAlt: 'شعار The Future Shield'
};
