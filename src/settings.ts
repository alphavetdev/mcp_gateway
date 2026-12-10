import fs from "node:fs";
import path from "node:path";
import type { AppConfig } from "./config.js";
import { TOOLSET_SCHEMA, migrateToolsetList } from "./toolsetMigration.js";
import { parseWebdavMap } from "./fileserver/paths.js";

/**
 * Admin-editable settings persisted to data/settings.json.
 * Values here OVERRIDE the .env defaults, so the server can be configured
 * entirely from the /admin UI after first start.
 */
export interface MutableSettings {
  tenantId?: string;
  clientId?: string;
  clientSecret?: string;
  baseUrl?: string;
  readOnly?: boolean;
  enabledToolsets?: string[] | null;
  /** Default per-user access for users without an individual profile. */
  defaultUserToolsets?: string[] | null;
  defaultUserReadOnly?: boolean;
  defaultPageItems?: number;
  maxPageItems?: number;
  maxDownloadBytes?: number;
  /** Optional Salesforce Connected App (Consumer Key / Secret). */
  salesforceClientId?: string;
  salesforceClientSecret?: string;
  salesforceLoginUrl?: string;
  salesforceScopes?: string;
  salesforceApiVersion?: string;
  /** Optional TT MCP server (Vectory / AP2). */
  ttMcpUrl?: string;
  ttMcpApiKey?: string;
  /** Optional Vectory SQL replica (read-only login). */
  sqlServer?: string;
  sqlPort?: number;
  sqlDatabase?: string;
  sqlUser?: string;
  sqlPassword?: string;
  sqlEncrypt?: boolean;
  /** Optional internal file server (IIS WebDAV): same line formats as ProjectFlow's settings. */
  fileServerWebdavMap?: string;
  fileServerDriveMap?: string;
  /** PEM of the internal CA that signed the WebDAV certificate (e.g. Alpha-Vet-CA2). */
  fileServerCaPem?: string;
  /** Toolset naming version of the stored lists (see toolsetMigration.ts). */
  toolsetSchema?: number;
}

export class SettingsStore {
  private settings: MutableSettings = {};

  constructor(private file: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (fs.existsSync(file)) {
      try {
        this.settings = JSON.parse(fs.readFileSync(file, "utf8")) as MutableSettings;
      } catch {
        this.settings = {};
      }
    }
  }

  /** True when stored toolset lists (here and in users.json) still use old names. */
  needsToolsetMigration(): boolean {
    return (this.settings.toolsetSchema ?? 1) < TOOLSET_SCHEMA;
  }

  /** Rename stored toolset lists; call AFTER users.json was migrated (this sets the marker). */
  migrateToolsets(): void {
    const s = this.settings;
    this.save({
      ...(s.enabledToolsets !== undefined ? { enabledToolsets: migrateToolsetList(s.enabledToolsets) } : {}),
      ...(s.defaultUserToolsets !== undefined ? { defaultUserToolsets: migrateToolsetList(s.defaultUserToolsets) } : {}),
      toolsetSchema: TOOLSET_SCHEMA,
    });
  }

  get(): MutableSettings {
    return { ...this.settings };
  }

  /** Merge a patch and persist. Empty-string secret means "keep existing". */
  save(patch: MutableSettings): void {
    const next: MutableSettings = { ...this.settings };
    for (const [k, v] of Object.entries(patch) as [keyof MutableSettings, unknown][]) {
      if (v === undefined) continue;
      if ((k === "clientSecret" || k === "salesforceClientSecret" || k === "ttMcpApiKey" || k === "sqlPassword") && v === "") continue; // masked in UI - keep stored value
      (next as Record<string, unknown>)[k] = v;
    }
    this.settings = next;
    fs.writeFileSync(this.file, JSON.stringify(next, null, 2), "utf8");
  }

  /** Effective config = env/base config overridden by stored settings. */
  effective(base: AppConfig): AppConfig {
    const s = this.settings;
    return {
      ...base,
      tenantId: s.tenantId ?? base.tenantId,
      clientId: s.clientId ?? base.clientId,
      clientSecret: s.clientSecret ?? base.clientSecret,
      baseUrl: (s.baseUrl ?? base.baseUrl).replace(/\/+$/, ""),
      readOnly: s.readOnly ?? base.readOnly,
      enabledToolsets: s.enabledToolsets !== undefined ? s.enabledToolsets : base.enabledToolsets,
      defaultUserAccess: {
        toolsets: s.defaultUserToolsets !== undefined ? s.defaultUserToolsets : base.defaultUserAccess.toolsets,
        readOnly: s.defaultUserReadOnly ?? base.defaultUserAccess.readOnly,
      },
      defaultPageItems: s.defaultPageItems ?? base.defaultPageItems,
      maxPageItems: s.maxPageItems ?? base.maxPageItems,
      maxDownloadBytes: s.maxDownloadBytes ?? base.maxDownloadBytes,
      salesforce: {
        clientId: s.salesforceClientId ?? base.salesforce.clientId,
        clientSecret: s.salesforceClientSecret ?? base.salesforce.clientSecret,
        loginUrl: (s.salesforceLoginUrl || base.salesforce.loginUrl).replace(/\/+$/, ""),
        scopes: s.salesforceScopes || base.salesforce.scopes,
        apiVersion: s.salesforceApiVersion || base.salesforce.apiVersion,
      },
      tt: {
        url: (s.ttMcpUrl || base.tt.url).replace(/\/+$/, ""),
        apiKey: s.ttMcpApiKey ?? base.tt.apiKey,
      },
      sql: {
        server: s.sqlServer || base.sql.server,
        port: s.sqlPort || base.sql.port,
        database: s.sqlDatabase || base.sql.database,
        user: s.sqlUser ?? base.sql.user,
        password: s.sqlPassword ?? base.sql.password,
        encrypt: s.sqlEncrypt ?? base.sql.encrypt,
      },
      fileServer: {
        webdavMap: s.fileServerWebdavMap ?? base.fileServer.webdavMap,
        driveMap: s.fileServerDriveMap ?? base.fileServer.driveMap,
        caPem: s.fileServerCaPem ?? base.fileServer.caPem,
      },
    };
  }
}

/** Vectory SQL is optional: tools exist only with server, user and password. */
export function isSqlConfigured(cfg: AppConfig): boolean {
  return !!(cfg.sql.server && cfg.sql.user && cfg.sql.password);
}

/** TT (Vectory / AP2) is optional: its toolset exists only with a URL and an API key. */
export function isTtConfigured(cfg: AppConfig): boolean {
  return !!(cfg.tt.url && cfg.tt.apiKey);
}

export function isEntraConfigured(cfg: AppConfig): boolean {
  return !!(cfg.tenantId && cfg.clientId && cfg.clientSecret);
}

/** IMAP is optional: users can link mailboxes only when IMAP_ENCRYPTION_KEY is set (env, never settings.json). */
export function isImapConfigured(cfg: AppConfig): boolean {
  return cfg.imapEncryptionKey.length >= 16;
}

/**
 * Internal file server (WebDAV) is optional: needs at least one WebDAV address and the env-only
 * encryption key (the users' domain passwords are stored encrypted, like IMAP passwords).
 */
export function isFileServerConfigured(cfg: AppConfig): boolean {
  return parseWebdavMap(cfg.fileServer.webdavMap).size > 0 && cfg.imapEncryptionKey.length >= 16;
}

/** Salesforce is optional: the toolset only exists when a Connected App is configured. */
export function isSalesforceConfigured(cfg: AppConfig): boolean {
  return !!(cfg.salesforce.clientId && cfg.salesforce.clientSecret);
}
