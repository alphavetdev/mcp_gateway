import crypto, { randomUUID, timingSafeEqual } from "node:crypto";
import path from "node:path";
import express, { type Request, type Response, type NextFunction } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { TokenValidator, userFromClaims } from "../auth/jwt.js";
import { OboAuth } from "../auth/obo.js";
import { OAuthProxy } from "../auth/oauthProxy.js";
import { GraphClient } from "../graph/client.js";
import { AuditLogger } from "../audit/audit.js";
import { buildMcpServer } from "./mcp.js";
import { ADMIN_HTML } from "./adminUi.js";
import { renderPortal, buildCapabilities, renderNav, renderHead } from "./portalUi.js";
import { renderChangelogPage, buildInfo, DEVELOPER } from "./changelog.js";
import { effectiveAccess, type UserAccess } from "../users.js";
import { allEndpoints } from "../tools/endpoints/all.js";
import { loadTtEndpoints } from "../tools/endpoints/tt.js";
import { SqlClient } from "../sql/client.js";
import type { EndpointDef } from "../tools/types.js";
import { isToolEnabled } from "../tools/registry.js";
import type { Toolset, ToolContext } from "../tools/types.js";
import { GRANT_TOOLSETS } from "../tools/types.js";
import { AppTokenProvider } from "../auth/appToken.js";
import { SettingsStore, isEntraConfigured, isSalesforceConfigured, isTtConfigured, isSqlConfigured, isImapConfigured, isFileServerConfigured, type MutableSettings } from "../settings.js";
import { ImapStore, type ImapSecurity } from "../imap/store.js";
import { verifyLogin, normalizeHost, IMAP_PORTS } from "../imap/client.js";
import { FileServerStore } from "../fileserver/store.js";
import { verifyLogin as verifyFileServerLogin } from "../fileserver/client.js";
import { parseWebdavMap, parseDriveMap, webdavRoots, webdavMapErrors, driveMapErrors } from "../fileserver/paths.js";
import { SalesforceAuth } from "../salesforce/auth.js";
import { UserRegistry } from "../users.js";
import { TOOLSET_SCHEMA, migrateToolsetList } from "../toolsetMigration.js";
import type { AppConfig } from "../config.js";

const ALL_TOOLSETS: Toolset[] = [
  "tt",
  "vectory",
  "salesforce",
  "salesforce-write",
  "salesforce-delete",
  "mail",
  "shared-mail",
  "mail-write",
  "shared-mail-write",
  "imap",
  "imap-write",
  "fileserver",
  "fileserver-write",
  "calendar",
  "calendar-write",
  "calendar-delete",
  "teams",
  "teams-write",
  "meetings",
  "meetings-org",
  "onenote",
  "sharepoint",
  "onedrive",
  "loop",
  "search",
  "contacts",
  "users",
];

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function decodeJwtPayload(token: string | undefined): Record<string, unknown> {
  try {
    const mid = (token ?? "").split(".")[1];
    return JSON.parse(Buffer.from(mid, "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

interface WebSession {
  accessToken: string;
  expiresAt: number;
  /** Entra object id - key of the user's optional Salesforce connection. */
  oid?: string;
  name?: string;
  upn?: string;
}

const SESSION_COOKIE = "mcp_portal";
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

export async function runHttp(baseCfg: AppConfig): Promise<void> {
  const store = new SettingsStore(path.resolve("data", "settings.json"));
  // Everyone who signed in (portal or MCP) + admin rights.
  const users = new UserRegistry(path.resolve("data", "users.json"));
  process.on("beforeExit", () => users.flush());
  // One-time toolset rename (TT proxy "vectory" -> "tt", ERP "vectory-sql" -> "vectory").
  // users.json first; the settings marker is written last, so a crash in between just reruns it.
  if (store.needsToolsetMigration()) {
    const n = users.migrateToolsets(migrateToolsetList);
    store.migrateToolsets();
    console.log(`Toolset names migrated to schema ${TOOLSET_SCHEMA} (${n} user profile(s)).`);
  }
  const audit = new AuditLogger(baseCfg.auditDir);

  // Runtime state - rebuilt whenever settings change from the admin UI.
  let cfg = store.effective(baseCfg);
  let validator: TokenValidator | null = null;
  let obo: OboAuth | null = null;
  function applySettings(): void {
    cfg = store.effective(baseCfg);
    if (isEntraConfigured(cfg)) {
      validator = new TokenValidator(cfg.tenantId, cfg.clientId);
      obo = new OboAuth(cfg);
    } else {
      validator = null;
      obo = null;
    }
  }
  applySettings();

  // TT (Vectory / AP2) tools are discovered from the TT MCP server; re-read on settings changes.
  let ttEndpoints: EndpointDef[] = [];
  let ttError: string | undefined;
  async function refreshTt(): Promise<void> {
    if (!isTtConfigured(cfg)) {
      ttEndpoints = [];
      ttError = undefined;
      return;
    }
    try {
      ttEndpoints = await loadTtEndpoints(cfg.tt);
      ttError = undefined;
      console.log(`  TT MCP       : ${ttEndpoints.length} tools from ${cfg.tt.url}`);
    } catch (err) {
      ttEndpoints = [];
      ttError = err instanceof Error ? err.message : String(err);
      console.error(`TT MCP tool discovery failed: ${ttError}`);
    }
  }
  void refreshTt();

  // Vectory SQL replica (read-only): one pool, rebuilt when the admin saves the SQL settings.
  let sqlClient: SqlClient | null = null;
  function refreshSql(): void {
    const old = sqlClient;
    sqlClient = isSqlConfigured(cfg) ? new SqlClient(cfg.sql) : null;
    if (old) void old.close();
  }
  refreshSql();
  const currentEndpoints = (): EndpointDef[] => [...allEndpoints, ...ttEndpoints];

  const oauthProxy = new OAuthProxy(() => cfg, path.resolve("data"));
  // Optional Salesforce: per-user OAuth connections keyed by Entra oid.
  const sfAuth = new SalesforceAuth(() => cfg, path.resolve("data"));
  const appTokens = new AppTokenProvider(() => cfg);
  // Optional IMAP: mailboxes each user links on the portal, passwords encrypted under IMAP_ENCRYPTION_KEY.
  const imapStore = new ImapStore(() => cfg.imapEncryptionKey, path.resolve("data"));
  // Linking only makes sense when this user's profile can actually use the imap tools.
  const imapUsable = (oid: string) =>
    isImapConfigured(cfg) &&
    currentEndpoints().some((d) => d.toolset === "imap" && isToolEnabled(d, cfg, effectiveAccess(users.get(oid), cfg.defaultUserAccess)));

  // Optional internal file server (WebDAV): each user links their own domain login, encrypted like IMAP passwords.
  const fileServerStore = new FileServerStore(() => cfg.imapEncryptionKey, path.resolve("data"));
  const fileServerUsable = (oid: string) =>
    isFileServerConfigured(cfg) &&
    currentEndpoints().some((d) => d.toolset === "fileserver" && isToolEnabled(d, cfg, effectiveAccess(users.get(oid), cfg.defaultUserAccess)));

  // ── Web portal sessions (landing-page Microsoft login) ──────────────
  const sessions = new Map<string, WebSession>();
  oauthProxy.webLoginHandler = (tokens, _req, res, next) => {
    const sid = crypto.randomBytes(24).toString("base64url");
    const id = decodeJwtPayload(tokens.id_token);
    const ac = decodeJwtPayload(tokens.access_token);
    const sess: WebSession = {
      accessToken: tokens.access_token,
      expiresAt: Date.now() + Math.min(tokens.expires_in * 1000, SESSION_TTL_MS),
      oid: (ac.oid ?? id.oid) as string | undefined,
      name: (id.name ?? ac.name) as string | undefined,
      upn: (id.preferred_username ?? ac.preferred_username ?? ac.upn) as string | undefined,
    };
    sessions.set(sid, sess);
    if (sess.oid) users.touch(sess.oid, { upn: sess.upn, name: sess.name }, "portal");
    const secure = cfg.baseUrl.startsWith("https") ? "; Secure" : "";
    res.setHeader(
      "Set-Cookie",
      `${SESSION_COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_MS / 1000}${secure}`
    );
    res.redirect(next || "/");
  };
  const getSession = (req: Request): { sid?: string; sess?: WebSession } => {
    const sid = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    const sess = sid ? sessions.get(sid) : undefined;
    if (sid && sess && sess.expiresAt < Date.now()) {
      sessions.delete(sid);
      return { sid };
    }
    return { sid, sess };
  };
  const profileSummary = (access?: UserAccess) => {
    const enabled = currentEndpoints().filter((d) => isToolEnabled(d, cfg, access));
    return {
      toolCount: enabled.length,
      writeToolCount: enabled.filter((d) => d.write).length,
      salesforceWrite: enabled.some((d) => d.toolset === "salesforce-write"),
      salesforceDelete: enabled.some((d) => d.toolset === "salesforce-delete"),
      ...buildCapabilities(enabled),
    };
  };

  const app = express();
  app.use(express.json({ limit: "4mb" }));
  app.use(oauthProxy.router());

  // ── Landing page ────────────────────────────────────────────────────
  app.get("/", async (req: Request, res: Response) => {
    const { sess } = getSession(req);
    let user: { name?: string; mail?: string; upn?: string; jobTitle?: string; isAdmin?: boolean } | undefined;
    let graphOk: boolean | undefined;
    let graphError: string | undefined;
    if (sess) {
      user = { name: sess.name, upn: sess.upn, isAdmin: users.isAdmin(sess.oid) };
      if (obo) {
        try {
          const gt = await obo.getGraphToken(sess.accessToken);
          const me = await fetch(
            "https://graph.microsoft.com/v1.0/me?$select=displayName,mail,userPrincipalName,jobTitle",
            { headers: { Authorization: `Bearer ${gt}` } }
          );
          if (me.ok) {
            const m = (await me.json()) as Record<string, string>;
            user = { name: m.displayName, mail: m.mail, upn: m.userPrincipalName, jobTitle: m.jobTitle, isAdmin: users.isAdmin(sess.oid) };
            graphOk = true;
          } else {
            graphError = `Graph /me HTTP ${me.status}`;
          }
        } catch (err) {
          graphError = err instanceof Error ? err.message : String(err);
        }
      } else {
        graphError = "A szerver Entra ID konfigurációja hiányos.";
      }
    }
    const sfConfigured = isSalesforceConfigured(cfg);
    const sfInfo = sfConfigured && sess?.oid ? sfAuth.info(sess.oid) : null;
    const known = sess?.oid ? users.get(sess.oid) : undefined;
    const access = sess?.oid ? effectiveAccess(known, cfg.defaultUserAccess) : undefined;
    const accessNote = access
      ? access.blocked
        ? "Az MCP-hozzáférésed le van tiltva a gatewayen — az AI-kliens nem tud a nevedben hívást indítani. Kérj engedélyt egy admintól."
        : known?.access
          ? `Egyéni jogosultsági profil: ${access.toolsets ? access.toolsets.length + " toolset engedélyezve" : "minden toolset"}${access.readOnly ? ", csak olvasás" : ""}.`
          : access.toolsets || access.readOnly
            ? `Alapértelmezett felhasználói jogosultság: ${access.toolsets ? access.toolsets.length + " toolset" : "minden toolset"}${access.readOnly ? ", csak olvasás" : ""}.`
            : undefined
      : undefined;
    res.type("html").send(
      renderPortal({
        configured: isEntraConfigured(cfg),
        baseUrl: cfg.baseUrl,
        ...profileSummary(access),
        accessNote,
        user,
        graphOk,
        graphError,
        loginError: typeof req.query.login_error === "string" ? req.query.login_error : undefined,
        sql: { configured: isSqlConfigured(cfg) },
        imap: sess?.oid && imapUsable(sess.oid) ? { accounts: imapStore.list(sess.oid) } : undefined,
        fileserver:
          sess?.oid && fileServerUsable(sess.oid)
            ? { login: fileServerStore.info(sess.oid), roots: webdavRoots(parseWebdavMap(cfg.fileServer.webdavMap)).map((r) => r.path) }
            : undefined,
        salesforce: sfConfigured
          ? {
              connected: !!sfInfo,
              info: sfInfo ?? undefined,
              loginUrl: cfg.salesforce.loginUrl,
              error: typeof req.query.sf_error === "string" ? req.query.sf_error : undefined,
              justConnected: req.query.sf === "connected",
              justDisconnected: req.query.sf === "disconnected",
            }
          : undefined,
      })
    );
  });

  // ── Optional Salesforce: link the signed-in user's own Salesforce login ──
  app.get("/auth/salesforce/connect", (req: Request, res: Response) => {
    const { sess } = getSession(req);
    if (!isSalesforceConfigured(cfg)) {
      res.redirect("/?sf_error=" + encodeURIComponent("A Salesforce-integráció nincs beállítva (admin: Salesforce Connected App)."));
      return;
    }
    if (!sess?.oid) {
      res.redirect("/?login_error=" + encodeURIComponent("Előbb jelentkezz be a Microsoft-fiókoddal, utána kötheted össze a Salesforce-ot."));
      return;
    }
    sfAuth.startConnect(sess.oid, sess.upn, res);
  });

  app.get("/auth/salesforce/callback", async (req: Request, res: Response) => {
    try {
      await sfAuth.handleCallback(req);
      res.redirect("/?sf=connected");
    } catch (err) {
      res.redirect("/?sf_error=" + encodeURIComponent(err instanceof Error ? err.message : String(err)));
    }
  });

  app.get("/auth/salesforce/disconnect", async (req: Request, res: Response) => {
    const { sess } = getSession(req);
    if (sess?.oid) await sfAuth.disconnect(sess.oid);
    res.redirect("/?sf=disconnected");
  });

  // ── Optional IMAP: the signed-in user links their own external mailboxes ──
  // JSON POST only (a cross-site form cannot send application/json; the cookie is SameSite=Lax).
  // The login is tested before anything is stored; the password is never sent back.
  app.post("/api/imap-accounts", async (req: Request, res: Response) => {
    const { sess } = getSession(req);
    if (!sess?.oid) {
      res.status(401).json({ error: "Előbb jelentkezz be a Microsoft-fiókoddal." });
      return;
    }
    if (!imapUsable(sess.oid)) {
      res.status(400).json({ error: "Az IMAP-postafiókok nincsenek engedélyezve számodra ezen a gatewayen." });
      return;
    }
    if (!req.is("application/json")) {
      res.status(415).json({ error: "JSON body expected." });
      return;
    }
    const b = (req.body ?? {}) as Record<string, unknown>;
    const str = (k: string) => (typeof b[k] === "string" ? (b[k] as string).trim() : "");
    try {
      const security: ImapSecurity = b.security === "starttls" ? "starttls" : "tls";
      const input = {
        label: str("label").slice(0, 80),
        email: str("email").slice(0, 200) || undefined,
        host: normalizeHost(str("host")),
        port: IMAP_PORTS[security],
        security,
        username: str("username") || str("email"),
        password: typeof b.password === "string" ? b.password : "",
      };
      if (!input.username || !input.password) throw new Error("A felhasználónév és a jelszó kötelező.");
      const t = await verifyLogin(input);
      const account = imapStore.add(sess.oid, input);
      audit.log({
        timestamp: new Date().toISOString(),
        user: sess.upn ?? sess.oid,
        session: sess.oid,
        tool: "portal:link-imap-account",
        operation: "WRITE",
        resourceType: "imapAccount",
        graphEndpoint: `imap:${input.host}`,
        httpMethod: "POST",
        success: true,
        durationMs: 0,
      });
      res.json({ ok: true, account, folders: t.folders });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/imap-accounts/:id/delete", (req: Request, res: Response) => {
    const { sess } = getSession(req);
    if (!sess?.oid) {
      res.status(401).json({ error: "Előbb jelentkezz be a Microsoft-fiókoddal." });
      return;
    }
    if (!req.is("application/json")) {
      res.status(415).json({ error: "JSON body expected." });
      return;
    }
    res.json({ ok: true, removed: imapStore.remove(sess.oid, String(req.params.id)) });
  });

  // ── Optional file server: the signed-in user links their own domain login (tested before storing) ──
  app.post("/api/fileserver-login", async (req: Request, res: Response) => {
    const { sess } = getSession(req);
    if (!sess?.oid) {
      res.status(401).json({ error: "Előbb jelentkezz be a Microsoft-fiókoddal." });
      return;
    }
    if (!fileServerUsable(sess.oid)) {
      res.status(400).json({ error: "A fájlszerver nincs engedélyezve számodra ezen a gatewayen." });
      return;
    }
    if (!req.is("application/json")) {
      res.status(415).json({ error: "JSON body expected." });
      return;
    }
    const b = (req.body ?? {}) as Record<string, unknown>;
    const username = typeof b.username === "string" ? b.username.trim() : "";
    const password = typeof b.password === "string" ? b.password : "";
    try {
      if (!username || !password) throw new Error("A felhasználónév és a jelszó kötelező.");
      if (username.length > 200 || /[:\r\n]/.test(username)) throw new Error("Érvénytelen felhasználónév (TARTOMÁNY\\felhasználó vagy felhasználó@tartomány).");
      const root = webdavRoots(parseWebdavMap(cfg.fileServer.webdavMap))[0];
      await verifyFileServerLogin(root.url, { username, password }, { caPem: cfg.fileServer.caPem || undefined });
      const info = fileServerStore.set(sess.oid, username, password);
      audit.log({
        timestamp: new Date().toISOString(),
        user: sess.upn ?? sess.oid,
        session: sess.oid,
        tool: "portal:link-fileserver-login",
        operation: "WRITE",
        resourceType: "fileServerLogin",
        graphEndpoint: `fileserver:${new URL(root.url).host}`,
        httpMethod: "POST",
        success: true,
        durationMs: 0,
      });
      res.json({ ok: true, login: info });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/fileserver-login/delete", (req: Request, res: Response) => {
    const { sess } = getSession(req);
    if (!sess?.oid) {
      res.status(401).json({ error: "Előbb jelentkezz be a Microsoft-fiókoddal." });
      return;
    }
    if (!req.is("application/json")) {
      res.status(415).json({ error: "JSON body expected." });
      return;
    }
    res.json({ ok: true, removed: fileServerStore.remove(sess.oid) });
  });

  app.get("/login", (req: Request, res: Response) => {
    if (!isEntraConfigured(cfg)) {
      res.redirect("/?login_error=" + encodeURIComponent("Az Entra ID beállítás még hiányzik (lásd /admin)."));
      return;
    }
    oauthProxy.startWebLogin(res, typeof req.query.next === "string" ? req.query.next : "/");
  });

  app.get("/logout", (req: Request, res: Response) => {
    const { sid } = getSession(req);
    if (sid) sessions.delete(sid);
    res.setHeader("Set-Cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; Max-Age=0`);
    res.redirect("/");
  });

  app.get("/ujdonsagok", (req, res) => {
    const { sess } = getSession(req);
    const isAdmin = !!sess?.oid && users.isAdmin(sess.oid);
    res.type("html").send(renderChangelogPage(renderNav("/ujdonsagok", { isAdmin }), renderHead("Újdonságok · AV MCP Gateway")));
  });

  app.get("/healthz", (_req, res) => {
    res.json({
      status: "ok",
      name: "av-mcp-gateway",
      version: buildInfo().version,
      build: buildInfo(),
      configured: isEntraConfigured(cfg),
      salesforce: isSalesforceConfigured(cfg),
      tt: isTtConfigured(cfg),
      vectorySql: isSqlConfigured(cfg),
      imap: isImapConfigured(cfg),
      fileServer: isFileServerConfigured(cfg),
    });
  });

  // MCP resource metadata: this server is its own authorization server
  // (OAuth proxy in front of Entra) so ChatGPT-style DCR clients can connect.
  app.get("/.well-known/oauth-protected-resource", (_req, res) => {
    res.json({
      resource: `${cfg.baseUrl}/mcp`,
      authorization_servers: [cfg.baseUrl],
      bearer_methods_supported: ["header"],
      scopes_supported: [`api://${cfg.clientId}/access_as_user`],
      resource_name: `AV MCP Gateway (fejlesztő: ${DEVELOPER})`,
      resource_documentation: `${cfg.baseUrl}/admin`,
    });
  });
  app.get("/.well-known/oauth-protected-resource/mcp", (_req, res) => {
    res.redirect(301, "/.well-known/oauth-protected-resource");
  });

  // ── MCP endpoint (stateless Streamable HTTP, per-request auth) ──────
  app.post("/mcp", async (req: Request, res: Response) => {
    if (!isEntraConfigured(cfg) || !validator || !obo) {
      res.status(503).json({
        error: "configuration_incomplete",
        error_description: "Entra ID settings are missing. Configure the server on /admin first.",
      });
      return;
    }
    const authHeader = req.headers.authorization ?? "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
    if (!token) {
      res
        .status(401)
        .set("WWW-Authenticate", `Bearer resource_metadata="${cfg.baseUrl}/.well-known/oauth-protected-resource"`)
        .json({ error: "unauthorized", error_description: "Missing bearer token" });
      return;
    }
    let claims;
    try {
      claims = await validator.validate(token);
    } catch (err) {
      res
        .status(401)
        .set("WWW-Authenticate", `Bearer resource_metadata="${cfg.baseUrl}/.well-known/oauth-protected-resource"`)
        .json({
          error: "invalid_token",
          error_description: err instanceof Error ? err.message : "Token validation failed",
        });
      return;
    }

    const oboRef = obo;
    const oid = (claims.oid as string) ?? "";
    if (oid) users.touch(oid, { upn: userFromClaims(claims), name: claims.name as string | undefined }, "mcp");
    const access = effectiveAccess(oid ? users.get(oid) : undefined, cfg.defaultUserAccess);
    if (access.blocked) {
      res.status(403).json({
        error: "forbidden",
        error_description: "Az MCP-hozzáférésed le van tiltva ezen a gatewayen. Kérj engedélyt egy gateway-admintól.",
      });
      return;
    }
    const ctx: ToolContext = {
      graph: new GraphClient(() => oboRef.getGraphToken(token)),
      // App-only client exists only for users granted an app-permission toolset (meetings-org).
      ...(access.grants?.includes("meetings-org") ? { appGraph: new GraphClient(() => appTokens.getToken()) } : {}),
      audit,
      user: userFromClaims(claims),
      session: oid || randomUUID(),
      config: cfg,
      access,
      ...(sqlClient ? { sql: sqlClient } : {}),
      ...(isImapConfigured(cfg) && oid
        ? {
            imap: {
              connectUrl: `${cfg.baseUrl}/`,
              accounts: () => imapStore.list(oid),
              credentials: (accountId: string) => imapStore.credentials(oid, accountId),
            },
          }
        : {}),
      ...(isFileServerConfigured(cfg) && oid
        ? {
            fileserver: {
              connectUrl: `${cfg.baseUrl}/`,
              map: parseWebdavMap(cfg.fileServer.webdavMap),
              drives: parseDriveMap(cfg.fileServer.driveMap),
              caPem: cfg.fileServer.caPem || undefined,
              info: () => fileServerStore.info(oid),
              credentials: () => fileServerStore.credentials(oid, `${cfg.baseUrl}/`),
              markInvalid: () => fileServerStore.markInvalid(oid),
            },
          }
        : {}),
      ...(isSalesforceConfigured(cfg) && oid
        ? {
            salesforce: {
              connectUrl: `${cfg.baseUrl}/`,
              client: () => sfAuth.clientFor(oid),
              info: () => sfAuth.info(oid),
            },
          }
        : {}),
    };

    const { server } = buildMcpServer(ctx, ttEndpoints);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null,
        });
      }
      console.error("MCP request error:", err);
    }
  });

  const methodNotAllowed = (_req: Request, res: Response) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed. This server runs in stateless mode - use POST /mcp." },
      id: null,
    });
  };
  app.get("/mcp", methodNotAllowed);
  app.delete("/mcp", methodNotAllowed);

  // ── Admin dashboard ─────────────────────────────────────────────────
  // Admin = signed-in Microsoft user flagged as admin in the user registry.
  // ADMIN_KEY (x-admin-key header) stays as bootstrap/fallback so the very
  // first admin can be created and the server can be configured headlessly.
  const hasAdminKey = (req: Request) => {
    const key = (req.headers["x-admin-key"] as string) ?? "";
    return !!cfg.adminKey && !!key && safeEqual(key, cfg.adminKey);
  };
  const adminPrincipal = (req: Request): { via: "session" | "key"; oid?: string; upn?: string; name?: string } | null => {
    const { sess } = getSession(req);
    if (sess?.oid && users.isAdmin(sess.oid)) return { via: "session", oid: sess.oid, upn: sess.upn, name: sess.name };
    if (hasAdminKey(req)) return { via: "key", oid: sess?.oid, upn: sess?.upn ?? "admin-key", name: sess?.name };
    return null;
  };
  const adminAuth = (req: Request, res: Response, next: NextFunction) => {
    const p = adminPrincipal(req);
    if (!p) {
      const { sess } = getSession(req);
      res.status(401).json({
        error: sess
          ? "Nem vagy admin. Kérj admin jogot egy meglévő admintól (Felhasználók fül), vagy add meg az admin kulcsot."
          : "Jelentkezz be a Microsoft-fiókoddal (adminként), vagy add meg az admin kulcsot.",
        loggedIn: !!sess,
      });
      return;
    }
    (req as Request & { admin?: typeof p }).admin = p;
    next();
  };

  app.get("/admin", (_req, res) => {
    res.type("html").send(ADMIN_HTML);
  });

  /** Who am I on the admin UI (no auth): drives the login/key bar. */
  app.get("/admin/api/me", (req, res) => {
    const { sess } = getSession(req);
    res.json({
      loggedIn: !!sess,
      name: sess?.name,
      upn: sess?.upn,
      isAdmin: users.isAdmin(sess?.oid),
      viaKey: !users.isAdmin(sess?.oid) && hasAdminKey(req),
      adminCount: users.adminCount(),
      keyConfigured: !!cfg.adminKey,
      entraConfigured: isEntraConfigured(cfg),
    });
  });

  /** Bootstrap: a signed-in user who knows ADMIN_KEY becomes admin (no admin needed yet). */
  app.post("/admin/api/claim-admin", (req, res) => {
    const { sess } = getSession(req);
    const key = String((req.body ?? {}).key ?? "");
    if (!sess?.oid) {
      res.status(401).json({ error: "Előbb jelentkezz be a Microsoft-fiókoddal." });
      return;
    }
    if (!cfg.adminKey || !safeEqual(key, cfg.adminKey)) {
      res.status(401).json({ error: "Hibás admin kulcs." });
      return;
    }
    users.touch(sess.oid, { upn: sess.upn, name: sess.name }, "portal");
    users.setAdmin(sess.oid, true, "admin-key");
    res.json({ ok: true, isAdmin: true });
  });

  app.get("/admin/api/users", adminAuth, (_req, res) => {
    res.json(
      users.list().map((u) => {
        const eff = effectiveAccess(u, cfg.defaultUserAccess);
        return {
          ...u,
          access: u.access ?? null,
          effectiveAccess: eff,
          effectiveToolCount: eff.blocked ? 0 : currentEndpoints().filter((d) => isToolEnabled(d, cfg, eff)).length,
          salesforce: sfAuth.info(u.oid),
          imapAccounts: imapStore.list(u.oid).map(({ id, label, host, username }) => ({ id, label, host, username })),
          fileServerLogin: fileServerStore.info(u.oid),
        };
      })
    );
  });

  app.put("/admin/api/users/:oid", adminAuth, (req, res) => {
    const p = (req as Request & { admin?: ReturnType<typeof adminPrincipal> }).admin!;
    const b = (req.body ?? {}) as Record<string, unknown>;
    try {
      if (typeof b.isAdmin === "boolean") {
        const u = users.setAdmin(String(req.params.oid), b.isAdmin, p.upn ?? p.via);
        res.json({ ok: true, user: u });
        return;
      }
      if (b.grant && typeof b.grant === "object") {
        const g = b.grant as Record<string, unknown>;
        const toolset = String(g.toolset ?? "");
        if (!(GRANT_TOOLSETS as string[]).includes(toolset)) throw new Error(`Only these toolsets can be granted: ${GRANT_TOOLSETS.join(", ")}.`);
        const granted = g.granted === true;
        const u = users.setGrant(String(req.params.oid), toolset, granted, p.upn ?? p.via);
        audit.log({
          timestamp: new Date().toISOString(),
          user: p.upn ?? p.oid ?? p.via,
          session: p.oid ?? "",
          tool: granted ? "admin:grant-toolset" : "admin:revoke-toolset",
          operation: "WRITE",
          resourceType: "user",
          graphEndpoint: `users/${u.upn ?? u.oid}`,
          httpMethod: "PUT",
          success: true,
          durationMs: 0,
          result: toolset,
        });
        res.json({ ok: true, user: u });
        return;
      }
      if ("access" in b) {
        const a = b.access;
        if (a === null) {
          res.json({ ok: true, user: users.setAccess(String(req.params.oid), null, p.upn ?? p.via) });
          return;
        }
        if (!a || typeof a !== "object") throw new Error("access must be an object or null.");
        const ao = a as Record<string, unknown>;
        const toolsets =
          ao.toolsets === null || ao.toolsets === undefined
            ? null
            : Array.isArray(ao.toolsets)
              ? ao.toolsets.filter((t): t is string => typeof t === "string" && (ALL_TOOLSETS as string[]).includes(t))
              : null;
        const u = users.setAccess(
          String(req.params.oid),
          { toolsets, readOnly: ao.readOnly === true, blocked: ao.blocked === true },
          p.upn ?? p.via
        );
        res.json({ ok: true, user: u });
        return;
      }
      res.status(400).json({ error: "Nothing to change (isAdmin, grant or access expected)." });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete("/admin/api/users/:oid/salesforce", adminAuth, async (req, res) => {
    await sfAuth.disconnect(String(req.params.oid));
    res.json({ ok: true });
  });

  app.delete("/admin/api/users/:oid/fileserver", adminAuth, (req, res) => {
    res.json({ ok: true, removed: fileServerStore.remove(String(req.params.oid)) });
  });

  app.delete("/admin/api/users/:oid/imap", adminAuth, (req, res) => {
    res.json({ ok: true, removed: imapStore.remove(String(req.params.oid)) });
  });

  // Tests what is in the form (not yet saved); an empty password field means the stored one.
  app.post("/admin/api/test-sql", adminAuth, async (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const str = (v: unknown, fallback: string) => (typeof v === "string" && v.trim() ? v.trim() : fallback);
    const port = Number(b.sqlPort);
    const testCfg = {
      server: str(b.sqlServer, cfg.sql.server),
      port: Number.isFinite(port) && port > 0 && port < 65536 ? Math.floor(port) : cfg.sql.port,
      database: str(b.sqlDatabase, cfg.sql.database),
      user: str(b.sqlUser, cfg.sql.user),
      password: typeof b.sqlPassword === "string" && b.sqlPassword ? b.sqlPassword : cfg.sql.password,
      encrypt: typeof b.sqlEncrypt === "boolean" ? b.sqlEncrypt : cfg.sql.encrypt,
    };
    if (!testCfg.server || !testCfg.user || !testCfg.password) {
      res.json({ ok: false, message: "A Vectory SQL szerver, felhasználó vagy jelszó hiányzik." });
      return;
    }
    const client = new SqlClient(testCfg);
    try {
      const r = await client.test();
      if (!r.ok) {
        res.json({ ok: false, message: `${r.error} (tesztelt felhasználó: ${testCfg.user})` });
        return;
      }
      res.json({
        ok: true,
        message:
          `${r.server} / ${r.database} (${r.login}) - Vectory ügyfelek: ${r.vectoryCustomers ?? "nem látható"}, alphavet ügyfelek: ${r.alphavetCustomers ?? "nem látható"}` +
          (r.writeRoles?.length ? ` - FIGYELEM: ez a login nem csak olvasó (${r.writeRoles.join(", ")}); kérj db_datareader felhasználót.` : "") +
          " Mentés nélkül nem lép életbe.",
      });
    } finally {
      void client.close();
    }
  });

  app.post("/admin/api/test-tt", adminAuth, async (_req, res) => {
    if (!isTtConfigured(cfg)) {
      res.json({ ok: false, message: "A TT MCP URL vagy az API-kulcs hiányzik." });
      return;
    }
    await refreshTt();
    if (ttError) res.json({ ok: false, message: ttError });
    else res.json({ ok: true, message: `${ttEndpoints.length} tool elérhető a TT MCP-szerveren`, tools: ttEndpoints.map((d) => d.name) });
  });

  app.post("/admin/api/test-salesforce", adminAuth, async (req, res) => {
    const { sess } = getSession(req);
    try {
      res.json(await sfAuth.testApp(sess?.oid));
    } catch (err) {
      res.json({ ok: false, checks: [{ name: "config", ok: false, message: err instanceof Error ? err.message : String(err) }] });
    }
  });

  app.get("/admin/api/settings", adminAuth, (_req, res) => {
    res.json({
      tenantId: cfg.tenantId,
      clientId: cfg.clientId,
      clientSecretSet: !!cfg.clientSecret,
      baseUrl: cfg.baseUrl,
      port: cfg.port,
      readOnly: cfg.readOnly,
      enabledToolsets: cfg.enabledToolsets,
      defaultUserAccess: cfg.defaultUserAccess,
      defaultPageItems: cfg.defaultPageItems,
      maxPageItems: cfg.maxPageItems,
      maxDownloadBytes: cfg.maxDownloadBytes,
      toolsetsAvailable: ALL_TOOLSETS,
      grantToolsets: GRANT_TOOLSETS,
      configured: isEntraConfigured(cfg),
      registeredMcpClients: oauthProxy.registeredClientCount(),
      redirectUri: `${cfg.baseUrl}/auth/callback`,
      sql: {
        server: cfg.sql.server,
        port: cfg.sql.port,
        database: cfg.sql.database,
        user: cfg.sql.user,
        passwordSet: !!cfg.sql.password,
        encrypt: cfg.sql.encrypt,
        configured: isSqlConfigured(cfg),
      },
      fileServer: {
        webdavMap: cfg.fileServer.webdavMap,
        driveMap: cfg.fileServer.driveMap,
        caPem: cfg.fileServer.caPem,
        configured: isFileServerConfigured(cfg),
        encryptionKeySet: isImapConfigured(cfg),
        linkedUsers: fileServerStore.count(),
      },
      tt: {
        url: cfg.tt.url,
        apiKeySet: !!cfg.tt.apiKey,
        configured: isTtConfigured(cfg),
        toolCount: ttEndpoints.length,
        tools: ttEndpoints.map((d) => d.name),
        error: ttError,
      },
      salesforce: {
        clientId: cfg.salesforce.clientId,
        clientSecretSet: !!cfg.salesforce.clientSecret,
        loginUrl: cfg.salesforce.loginUrl,
        scopes: cfg.salesforce.scopes,
        apiVersion: cfg.salesforce.apiVersion,
        callbackUrl: sfAuth.callbackUrl(),
        configured: isSalesforceConfigured(cfg),
        connectedUsers: sfAuth.connectedCount(),
      },
    });
  });

  app.put("/admin/api/settings", adminAuth, async (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const patch: MutableSettings = {};
    if (typeof b.tenantId === "string") patch.tenantId = b.tenantId.trim();
    if (typeof b.clientId === "string") patch.clientId = b.clientId.trim();
    if (typeof b.clientSecret === "string") patch.clientSecret = b.clientSecret.trim();
    if (typeof b.baseUrl === "string" && b.baseUrl.trim()) patch.baseUrl = b.baseUrl.trim();
    if (typeof b.readOnly === "boolean") patch.readOnly = b.readOnly;
    if (b.enabledToolsets === null) patch.enabledToolsets = null;
    else if (Array.isArray(b.enabledToolsets)) {
      patch.enabledToolsets = b.enabledToolsets.filter(
        (t): t is string => typeof t === "string" && (ALL_TOOLSETS as string[]).includes(t)
      );
    }
    if (b.defaultUserToolsets === null) patch.defaultUserToolsets = null;
    else if (Array.isArray(b.defaultUserToolsets)) {
      patch.defaultUserToolsets = b.defaultUserToolsets.filter(
        (t): t is string => typeof t === "string" && (ALL_TOOLSETS as string[]).includes(t)
      );
    }
    if (typeof b.defaultUserReadOnly === "boolean") patch.defaultUserReadOnly = b.defaultUserReadOnly;
    for (const k of ["defaultPageItems", "maxPageItems", "maxDownloadBytes"] as const) {
      const v = Number(b[k]);
      if (Number.isFinite(v) && v > 0) patch[k] = Math.floor(v);
    }
    // Optional Salesforce Connected App (empty secret = keep, empty key = integration off).
    if (typeof b.salesforceClientId === "string") patch.salesforceClientId = b.salesforceClientId.trim();
    if (typeof b.salesforceClientSecret === "string") patch.salesforceClientSecret = b.salesforceClientSecret.trim();
    if (typeof b.salesforceLoginUrl === "string") {
      const raw = b.salesforceLoginUrl.trim();
      if (!raw) patch.salesforceLoginUrl = "";
      else {
        let parsed: URL | null = null;
        try {
          parsed = new URL(raw);
        } catch {
          /* invalid */
        }
        if (parsed && /\/auth\/salesforce\/callback\/?$/.test(parsed.pathname)) {
          res.status(400).json({
            error:
              "A Callback URL-t nem ide kell írni: az a gateway saját címe, amit a Salesforce Connected App \"Callback URL\" mezőjébe kell bemásolni (" +
              sfAuth.callbackUrl() +
              "). A Login URL a Salesforce bejelentkezési domainje: https://login.salesforce.com, sandboxnál https://test.salesforce.com, vagy a My Domain (https://<ceg>.my.salesforce.com).",
          });
          return;
        }
        if (!parsed || parsed.protocol !== "https:" || !/salesforce\.com$|\.force\.com$|^127\.0\.0\.1$|^localhost$/i.test(parsed.hostname)) {
          res.status(400).json({
            error:
              "Érvénytelen Salesforce Login URL: \"" + raw + "\". https://login.salesforce.com, https://test.salesforce.com vagy a My Domain címe (https://<ceg>.my.salesforce.com) adható meg.",
          });
          return;
        }
        // Only the origin matters (any path pasted from the browser is dropped).
        patch.salesforceLoginUrl = parsed.origin;
      }
    }
    if (typeof b.salesforceScopes === "string") patch.salesforceScopes = b.salesforceScopes.trim();
    if (typeof b.salesforceApiVersion === "string" && /^(v\d+\.\d+)?$/.test(b.salesforceApiVersion.trim())) {
      patch.salesforceApiVersion = b.salesforceApiVersion.trim();
    }
    if (typeof b.ttMcpUrl === "string") {
      const raw = b.ttMcpUrl.trim();
      if (raw && !/^https:\/\/[^\s]+$/i.test(raw)) {
        res.status(400).json({ error: "Érvénytelen TT MCP URL: https://... formátum kell (pl. https://tt.dokiforvet.hu/mcp)." });
        return;
      }
      patch.ttMcpUrl = raw;
    }
    if (typeof b.ttMcpApiKey === "string") patch.ttMcpApiKey = b.ttMcpApiKey.trim();
    if (typeof b.sqlServer === "string") patch.sqlServer = b.sqlServer.trim();
    if (b.sqlPort !== undefined) { const p = Number(b.sqlPort); if (Number.isFinite(p) && p > 0 && p < 65536) patch.sqlPort = Math.floor(p); }
    if (typeof b.sqlDatabase === "string") patch.sqlDatabase = b.sqlDatabase.trim();
    if (typeof b.sqlUser === "string") patch.sqlUser = b.sqlUser.trim();
    if (typeof b.sqlPassword === "string") patch.sqlPassword = b.sqlPassword;
    if (typeof b.sqlEncrypt === "boolean") patch.sqlEncrypt = b.sqlEncrypt;
    if (typeof b.fileServerWebdavMap === "string") {
      const errs = webdavMapErrors(b.fileServerWebdavMap);
      if (errs.length) {
        res.status(400).json({ error: "Fájlszerver WebDAV-címek: " + errs.join(" ") });
        return;
      }
      patch.fileServerWebdavMap = b.fileServerWebdavMap.trim();
    }
    if (typeof b.fileServerDriveMap === "string") {
      const errs = driveMapErrors(b.fileServerDriveMap);
      if (errs.length) {
        res.status(400).json({ error: "Fájlszerver meghajtóbetűk: " + errs.join(" ") });
        return;
      }
      patch.fileServerDriveMap = b.fileServerDriveMap.trim();
    }
    if (typeof b.fileServerCaPem === "string") {
      const pem = b.fileServerCaPem.trim();
      if (pem && !/^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----$/.test(pem)) {
        res.status(400).json({ error: "A CA-tanúsítvány PEM formátumú legyen (-----BEGIN CERTIFICATE----- … -----END CERTIFICATE-----)." });
        return;
      }
      patch.fileServerCaPem = pem;
    }
    store.save(patch);
    // Names only, never values: lets an admin see when a secret was (re)written, e.g. by browser autofill.
    const secretsWritten = (["clientSecret", "salesforceClientSecret", "ttMcpApiKey", "sqlPassword"] as const).filter((k) => patch[k]);
    const who = (req as Request & { admin?: ReturnType<typeof adminPrincipal> }).admin;
    audit.log({
      timestamp: new Date().toISOString(),
      user: who?.upn ?? who?.oid ?? "admin",
      session: who?.oid ?? "",
      tool: "admin:save-settings",
      operation: "WRITE",
      resourceType: "settings",
      graphEndpoint: "admin",
      httpMethod: "PUT",
      success: true,
      durationMs: 0,
      result: secretsWritten.length ? `secrets written: ${secretsWritten.join(", ")}` : "no secret changed",
    });
    applySettings();
    refreshSql();
    await refreshTt();
    res.json({ ok: true, configured: isEntraConfigured(cfg), tt: { configured: isTtConfigured(cfg), toolCount: ttEndpoints.length, error: ttError } });
  });

  // File server reachability from the gateway (DNS, network, TLS with the configured CA): an
  // unauthenticated PROPFIND must come back 401 from IIS. Uses the form values (not yet saved).
  app.post("/admin/api/test-fileserver", adminAuth, async (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const mapRaw = typeof b.fileServerWebdavMap === "string" ? b.fileServerWebdavMap : cfg.fileServer.webdavMap;
    const caPem = (typeof b.fileServerCaPem === "string" ? b.fileServerCaPem : cfg.fileServer.caPem).trim();
    const roots = webdavRoots(parseWebdavMap(mapRaw));
    if (!roots.length) {
      res.json({ ok: false, message: "Nincs érvényes WebDAV-cím megadva." });
      return;
    }
    const https = await import("node:https");
    const tls = await import("node:tls");
    const probe = (url: string) =>
      new Promise<string>((resolve) => {
        const r = https.request(url, { method: "PROPFIND", headers: { Depth: "0" }, timeout: 10_000, ...(caPem ? { ca: [...tls.rootCertificates, caPem] } : {}) }, (resp) => {
          resp.resume();
          const auth = ([] as string[]).concat(resp.headers["www-authenticate"] ?? []).join(", ");
          resolve(
            resp.statusCode === 401
              ? /basic/i.test(auth)
                ? `✓ ${url} elérhető, a tanúsítvány rendben, Basic-belépést kér`
                : `✗ ${url} elérhető, de nem kínál Basic-belépést (${auth || "nincs WWW-Authenticate"}); az IIS-en a Basic Authenticationt be kell kapcsolni`
              : `? ${url} válasza ${resp.statusCode} (belépés nélkül 401-et várnánk)`
          );
        });
        r.on("timeout", () => r.destroy(new Error("időtúllépés")));
        r.on("error", (e: NodeJS.ErrnoException) => resolve(`✗ ${url}: ${e.code ?? ""} ${e.message}`.trim()));
        r.end();
      });
    const lines = await Promise.all(roots.map((r) => probe(r.url)));
    res.json({ ok: lines.every((l) => l.startsWith("✓")), message: lines.join(" | ") });
  });

  // Validates tenant/client/secret with a client-credentials token request.
  app.post("/admin/api/test-connection", adminAuth, async (_req, res) => {
    if (!isEntraConfigured(cfg)) {
      res.json({ ok: false, message: "Tenant ID, Client ID es Client Secret megadasa szukseges." });
      return;
    }
    try {
      const body = new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        grant_type: "client_credentials",
        scope: "https://graph.microsoft.com/.default",
      });
      const r = await fetch(`https://login.microsoftonline.com/${cfg.tenantId}/oauth2/v2.0/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
      const data = (await r.json()) as Record<string, unknown>;
      if (r.ok && data.access_token) {
        // Application permissions in the token (names only) - shows whether the org-wide transcript permissions are consented.
        let roles: string[] = [];
        try {
          roles = (JSON.parse(Buffer.from(String(data.access_token).split(".")[1], "base64url").toString("utf8")) as { roles?: string[] }).roles ?? [];
        } catch { /* opaque token */ }
        const need = ["OnlineMeetingTranscript.Read.All", "OnlineMeetings.Read.All", "User.Read.All"];
        const missing = need.filter((n) => !roles.includes(n));
        res.json({
          ok: true,
          message:
            "Entra ID kapcsolat rendben (tenant, client ID es secret ervenyes). " +
            (missing.length
              ? `Szervezeti meeting-atiratokhoz (meetings-org) hianyzo alkalmazas-engedely: ${missing.join(", ")}.`
              : "A szervezeti meeting-atiratok (meetings-org) alkalmazas-engedelyei megvannak."),
          roles,
        });
      } else {
        res.json({
          ok: false,
          message: `${data.error ?? r.status}: ${String(data.error_description ?? "ismeretlen hiba").split("\n")[0]}`,
        });
      }
    } catch (err) {
      res.json({ ok: false, message: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/admin/api/tools", adminAuth, (_req, res) => {
    const tools = currentEndpoints()
      .filter((d) => isToolEnabled(d, cfg))
      .map((d) => ({
        name: d.name,
        toolset: d.toolset,
        write: !!d.write,
        method: d.method,
        path: d.provider === "salesforce" ? `Salesforce ${d.path}` : d.provider === "tt" ? `TT MCP ${d.path}` : d.provider === "sql" ? `Vectory SQL ${d.path}` : d.provider === "imap" ? `IMAP ${d.path.replace("imap://", "")}` : d.provider === "fileserver" ? `WebDAV ${d.path.replace("fileserver://", "")}` : d.path,
        scopes: d.scopes,
        description: d.description,
      }));
    res.json(tools);
  });

  app.get("/admin/api/audit/days", adminAuth, (_req, res) => {
    res.json(audit.listDays());
  });

  app.get("/admin/api/audit", adminAuth, (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 200, 2000);
    const day = typeof req.query.day === "string" && req.query.day ? req.query.day : undefined;
    const user = typeof req.query.user === "string" ? req.query.user.toLowerCase() : "";
    const tool = typeof req.query.tool === "string" ? req.query.tool.toLowerCase() : "";
    let entries = day ? audit.readDay(day, 5000) : audit.getRecent(2000);
    if (day) entries = entries.reverse(); // newest first, like getRecent
    if (user) entries = entries.filter((e) => e.user.toLowerCase().includes(user));
    if (tool) entries = entries.filter((e) => e.tool.toLowerCase().includes(tool));
    res.json(entries.slice(0, limit));
  });

  app.listen(cfg.port, () => {
    console.log(`av-mcp-gateway listening on ${cfg.baseUrl}`);
    console.log(`  MCP endpoint : POST ${cfg.baseUrl}/mcp (bearer token required)`);
    console.log(`  OAuth proxy  : ${cfg.baseUrl}/.well-known/oauth-authorization-server (DCR-capable clients: ChatGPT, Claude)`);
    console.log(`  Admin UI     : ${cfg.baseUrl}/admin`);
    if (!isEntraConfigured(cfg)) {
      console.log(`  NOTE: Entra ID is NOT configured yet - open ${cfg.baseUrl}/admin to set it up.`);
    }
    console.log(`  IMAP         : ${isImapConfigured(cfg) ? `ON (${imapStore.count()} linked mailbox(es))` : "off (IMAP_ENCRYPTION_KEY not set)"}`);
    console.log(`  File server  : ${isFileServerConfigured(cfg) ? `ON (${fileServerStore.count()} linked login(s))` : "off (no WebDAV address or IMAP_ENCRYPTION_KEY)"}`);
    console.log(`  Salesforce   : ${isSalesforceConfigured(cfg) ? `optional toolset ON (callback ${sfAuth.callbackUrl()})` : "off (no Connected App configured)"}`);
  });
}
