# AV MCP Gateway – working rules

- **Every deploy gets an "Újdonságok" entry.** Before redeploying, add a new entry at the top of
  `CHANGELOG` in `src/server/changelog.ts` (date, short hash of the deployed HEAD, Hungarian,
  user-facing bullets). The landing page shows the latest entry; `/ujdonsagok` lists all.
- Commit and push after every finished change (`main`, github.com/kharonx/mcp_gateway).
- Deploy: Coolify UI (http://coolify.alpha-vet.hu:8000, app **mcp-gateway**) → Actions → Redeploy.
  No push webhook. Production: https://mcp-gateway.doki4vet.hu.
- `npm run build` then `npm run matrix` (regenerates `docs/tool-matrix.md`) before committing tool changes.
- MCP `instructions` are GENERATED in `src/server/mcp.ts` (`buildInstructions`) from the enabled toolsets plus
  the newest changelog entry; never hand-edit capability claims there - add a toolset label to `TOOLSET_LABELS`
  when adding a toolset. `get-gateway-info` (toolset `gateway`, always on) returns the same profile to the AI.
- Per-user access: `KnownUser.access` (`src/users.ts`, edited on the admin "Felhasználók" tab) narrows the
  gateway-wide profile per user (toolset allowlist, readOnly, blocked); users without one get
  `cfg.defaultUserAccess` (admin settings). `isToolEnabled(def, cfg, access)` is the single enforcement point,
  used by the MCP server, the portal and the admin user list; blocked users get 403 on /mcp.
- TT (our product-support system; its customer data comes partly from Vectory) is optional: toolset `tt`, provider `tt`. The gateway is an MCP *client* of the TT
  server (`src/tt/client.ts`, shared API key from admin settings / `TT_MCP_API_KEY`); tools are discovered at
  runtime (`loadTtEndpoints`, re-run on settings save) and passed to `buildMcpServer(ctx, extra)`. Never add
  direct SQL access to meditrade/alphavet here - read-only TT tools only.
- Vectory = our ERP. Optional: toolset `vectory`, provider `sql` (`src/sql/client.ts`, `src/tools/endpoints/vectorySql.ts`),
  READ-ONLY by contract: every query passes `assertReadOnlySelect` and a row cap; use parameters (`@name`), never
  string-inline values; customer key is `UGYFEL.VEVOKOD` in meditrade (not UGYFELKOD), `UGYFEL.UGYFELKOD` in alphavet.
  Per-user admin GRANT (`GRANT_TOOLSETS` in `src/tools/types.ts`): only users with `KnownUser.grants` containing `vectory`
  (admin "Felhasználók" tab, audited `admin:grant-toolset`) get it, regardless of their toolset allowlist; `blocked` and
  the gateway-wide toolset list still win.
- Salesforce is optional: tools with `provider: "salesforce"` are registered only when a Connected
  App is configured (admin UI / `SF_CLIENT_ID`); per-user OAuth (PKCE) keyed by Entra oid in
  `data/salesforce-tokens.json`. Reads live in `salesforce.ts` (toolset `salesforce`), writes in
  `salesforceWrite.ts` (toolset `salesforce-write`, every tool `confirmRequired`); the single delete tool
  lives in the same file under toolset `salesforce-delete`, which is opt-in (enabled only when listed
  explicitly in `ENABLED_TOOLSETS` / the admin toolset list). Mirrors Salesforce's hosted MCP split
  (SObject Reads / Mutations / Deletes).
  Never write Salesforce (or any) secrets into the repo.
- Graph quirks already handled (keep them): OneNote notebooks/sections return no `@odata.nextLink`
  (`skipPaging`), OneNote pages have no full-text search in v1.0, `parentNotebook` needs `$expand`,
  `sectionGroup` has no `links` property, large collections continue via `cursor`/`nextCursor`.
- IMAP is optional: toolsets `imap` (read) + `imap-write` (mark read only), provider `imap`, on only when env
  `IMAP_ENCRYPTION_KEY` is set (`isImapConfigured`). Users link their OWN mailboxes on the portal
  (`POST /api/imap-accounts`, login tested before storing); passwords AES-GCM-encrypted in `data/imap-accounts.json`
  (`src/imap/store.ts`). Never add a tool that accepts or returns IMAP credentials. `src/imap/client.ts`: SSRF guard
  (resolve + block private ranges, ports 993/143 only), read tools open folders readOnly (EXAMINE, never set \Seen),
  message ids = folder + UIDVALIDITY + UID.
- Internal file server (ProjectFlow's WebDAV, IIS at e.g. https://nfsdav.alpha-vet.local): toolsets `fileserver` (read) +
  `fileserver-write` (upload create-only or ETag `ifMatch` overwrite, MKCOL; `confirmRequired`; never delete/move/rename),
  provider `fileserver`, on only with an admin WebDAV map AND env `IMAP_ENCRYPTION_KEY` (`isFileServerConfigured`).
  Each user links their OWN domain login on the portal (`POST /api/fileserver-login`, tested before storing, AES-GCM in
  `data/fileserver-logins.json`, `src/fileserver/store.ts`) so NTFS rights apply per user; never a shared service account,
  never a tool that accepts or returns credentials. Basic auth over HTTPS only (`src/fileserver/client.ts`); a 401 marks the
  login invalid and it is not used again until re-linked (AD lockout protection - never add retries). URLs are built ONLY
  from the admin map (`src/fileserver/paths.ts`, ported from feladatkezelo `src/lib/file-links/unc.ts`, same line format);
  redirects are not followed; the internal CA PEM (Alpha-Vet-CA2) comes from admin settings.
- Org-wide Teams transcripts: toolset `meetings-org`, provider `graph-app` (`src/tools/endpoints/meetingsOrg.ts`), also in
  `GRANT_TOOLSETS` (admin grants it per user). The ONLY tools that use APPLICATION permissions (client credentials,
  `src/auth/appToken.ts`, `ctx.appGraph` is created only for granted users); never route other tools through `appGraph`.
  Tenant prerequisites: app permissions OnlineMeetingTranscript.Read.All + OnlineMeetings.Read.All + User.Read.All
  (admin consent) and a Teams application access policy (`New-/Grant-CsApplicationAccessPolicy`). Audit prefix `graph-app:`.
- Toolset renames go through `src/toolsetMigration.ts` (stored settings + users.json are rewritten once at startup,
  marker `toolsetSchema` in settings.json). Schema 2 (2026-10): TT proxy `vectory` -> `tt`, ERP `vectory-sql` -> `vectory`.
