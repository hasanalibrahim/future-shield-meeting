# Storage — where things live

## In GitHub (this repo)
- Application code (`server.js`, `public/*`)
- Config **templates** only (`.env.example` with empty values)
- Documentation

## Never in GitHub
- Accounts, projects, meeting history, chat, decisions
- Recordings and uploaded files
- Secrets, tokens, passwords, real `.env` values

That is user/company **data**. It belongs in a private database and
private object storage, with access control and backups.

## Current persistence (honest state, Dec 20 2026)
- Workspace data (projects, accounts, meeting history) is stored by the
  server in `data/workspace.json` on the Railway filesystem, mirrored in
  each browser's localStorage.
- Uploaded files and recordings are stored under `data/uploads/` on the
  same filesystem.
- Railway's filesystem is **ephemeral**: a redeploy/restart can lose
  server-side data and recordings. Browser mirrors may restore workspace
  metadata, but not recording files. This is NOT permanent cloud storage.

## Plug-in design
The server isolates persistence behind `loadWorkspace()` /
`saveWorkspace()` and the `/api/files` handlers. To make storage durable:
1. Set `DATABASE_URL` (private Postgres) and move workspace JSON rows
   (projects/accounts/meetings) into tables behind those two functions.
2. Set `OBJECT_STORAGE_*` (private S3-compatible bucket) and move
   `/api/files` upload/download/delete to signed object-storage URLs.
3. Keep secrets only in the host's env/secret settings.

No client change is needed: the API shapes stay the same.

## Repository visibility
This repository was created **public** on Dec 1, 2026. Making it private
is the owner's decision; it has not been changed automatically.
