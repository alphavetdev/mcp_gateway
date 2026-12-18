import type { ZodRawShape } from "zod";
import type { GraphClient } from "../graph/client.js";
import type { AuditLogger, AuditEntry } from "../audit/audit.js";
import type { AppConfig } from "../config.js";
import type { SalesforceClient } from "../salesforce/client.js";
import type { SfConnectionInfo } from "../salesforce/auth.js";
import type { UserAccess } from "../users.js";
import type { SqlClient } from "../sql/client.js";
import type { ImapAccountInfo, ImapCredentials } from "../imap/store.js";
import type { FileServerLoginInfo } from "../fileserver/store.js";
import type { DriveMap, WebdavMap } from "../fileserver/paths.js";

/** Logical toolsets of the Reporting profile (spec section 24). */
export type Toolset =
  | "gateway"
  | "tt"
  | "vectory"
  | "salesforce"
  | "salesforce-write"
  | "salesforce-delete"
  | "mail"
  | "mail-write"
  | "imap"
  | "imap-write"
  | "fileserver"
  | "fileserver-write"
  | "shared-mail"
  | "shared-mail-write"
  | "calendar"
  | "calendar-write"
  | "calendar-delete"
  | "teams"
  | "teams-write"
  | "meetings"
  | "meetings-org"
  | "onenote"
  | "sharepoint"
  | "onedrive"
  | "loop"
  | "search"
  | "contacts"
  | "users";

export const WRITE_TOOLSETS: Toolset[] = ["mail-write", "shared-mail-write", "imap-write", "fileserver-write", "calendar-write", "calendar-delete", "teams-write", "salesforce-write", "salesforce-delete"];

/** Destructive toolsets: active only when listed explicitly in ENABLED_TOOLSETS / the admin toolset list. */
export const OPT_IN_TOOLSETS: Toolset[] = ["salesforce-delete", "calendar-delete"];
/**
 * Granted per user: available only to users an admin granted it to on the "Felhasználók" tab
 * (KnownUser.grants), independent of their toolset profile. Holders get every tool of the toolset.
 */
export const GRANT_TOOLSETS: Toolset[] = ["vectory", "meetings-org"];

export interface QueryCapabilities {
  filter?: boolean;
  search?: boolean;
  orderby?: boolean;
  select?: boolean;
  /** Fixed $expand value always sent (e.g. "fields" for list items). */
  expand?: string;
}

/**
 * Declarative endpoint definition: one entry = one MCP tool = one allowlisted
 * Microsoft Graph endpoint. This is the implementation of the
 * tool -> endpoint -> method -> permission -> READ/WRITE matrix.
 */
export interface EndpointDef {
  name: string;
  description: string;
  toolset: Toolset;
  write?: boolean;
  /** Data source. Default "graph" (Microsoft Graph, delegated); "graph-app" = Graph with the gateway's APPLICATION permissions (org-wide, admin-granted toolsets only); "salesforce" tools run through the caller's own Salesforce connection. */
  provider?: "graph" | "graph-app" | "salesforce" | "gateway" | "tt" | "sql" | "imap" | "fileserver";
  /** Custom implementation (non-Graph providers). Receives validated inputs and the tool context. */
  handler?: (args: Record<string, any>, ctx: ToolContext) => Promise<unknown>;
  /** Delegated Graph scopes used by this tool (documentation + matrix). */
  scopes: string[];
  method: "GET" | "POST" | "PATCH" | "DELETE";
  /** Graph v1.0 path template, placeholders in {braces} become required string inputs. */
  path: string;
  pathParamDescriptions?: Record<string, string>;
  /** Audit resource type. */
  resourceType: string;
  paginated?: boolean;
  /** Some endpoints reject $top above a lower bound (e.g. chat messages: 50). */
  maxTop?: number;
  /** Endpoints that reject $top entirely. */
  noTop?: boolean;
  /**
   * Collections that never return @odata.nextLink (OneNote notebooks/sections/
   * sectionGroups): page with $skip until a short page comes back.
   */
  skipPaging?: boolean;
  defaultSelect?: string;
  defaultOrderby?: string;
  query?: QueryCapabilities;
  /** Adds timeRange/from/to inputs, applied as $filter on this property. */
  timeFilterProperty?: string;
  /** "filter" (default): OData $filter; "queryParams": startDateTime/endDateTime query params (calendarView). */
  timeParamStyle?: "filter" | "queryParams";
  /** Fail if no time range was supplied (calendarView requires one). */
  timeRequired?: boolean;
  /** Send full-text search as plain `search=` instead of OData `$search` (OneNote pages). */
  plainSearch?: boolean;
  /** Mail only: when $search is used, fold the time range into KQL instead of $filter. */
  kqlTime?: boolean;
  /** Adds ConsistencyLevel: eventual + $count=true (advanced /users queries). */
  consistencyLevel?: boolean;
  staticQuery?: Record<string, string>;
  accept?: string;
  /** Fetch binary content and run text extraction (files, attachments). */
  binary?: boolean;
  /** Source-tracking mapper key (see graph/source.ts). */
  sourceType?: string;
  /** Extra tool inputs beyond path params and generic query params. */
  extraInput?: ZodRawShape;
  buildBody?: (args: Record<string, any>) => unknown;
  buildQuery?: (args: Record<string, any>) => Record<string, string | undefined>;
  /** Safety policy: tool refuses to run unless confirm=true is passed (send-mail). */
  confirmRequired?: boolean;
  /** Extract WRITE audit fields (recipients, subject, ...) from args/result. */
  auditWrite?: (args: Record<string, any>, result: any) => Partial<AuditEntry>;
  /** Extra audit fields for a READ tool whose path template does not name the resource (e.g. organizer taken from a URL). */
  auditRead?: (args: Record<string, any>) => Partial<AuditEntry>;
  transform?: (data: any, args: Record<string, any>) => unknown | Promise<unknown>;
}

/** Per-request access to the calling user's optional Salesforce connection. */
export interface SalesforceAccess {
  /** Landing page URL where the user links their Salesforce login. */
  connectUrl: string;
  /** Client bound to the caller's connection, or null when this user has not connected Salesforce yet. */
  client(): SalesforceClient | null;
  info(): SfConnectionInfo | null;
}

/** Per-request access to the calling user's linked IMAP mailboxes (HTTP mode with IMAP_ENCRYPTION_KEY). */
export interface ImapAccess {
  /** Portal URL where the user links mailboxes. */
  connectUrl: string;
  accounts(): ImapAccountInfo[];
  credentials(accountId: string): ImapCredentials;
}

/** Per-request access to the internal file server (WebDAV) with the caller's own linked domain login. */
export interface FileServerAccess {
  /** Portal URL where the user links their domain login. */
  connectUrl: string;
  map: WebdavMap;
  drives: DriveMap;
  caPem?: string;
  info(): FileServerLoginInfo | null;
  /** Decrypted login; throws when not linked or invalidated. */
  credentials(): { username: string; password: string };
  /** The file server answered 401: stop using the stored login (AD lockout protection). */
  markInvalid(): void;
}

export interface ToolContext {
  graph: GraphClient;
  /** App-only (client-credentials) Graph client - ONLY for provider "graph-app" tools (toolset meetings-org). */
  appGraph?: GraphClient;
  audit: AuditLogger;
  user: string;
  session: string;
  config: AppConfig;
  /** Present only in HTTP mode with a configured Salesforce Connected App. */
  salesforce?: SalesforceAccess;
  /** Present only in HTTP mode with IMAP_ENCRYPTION_KEY set. */
  imap?: ImapAccess;
  /** Present only in HTTP mode with a configured WebDAV map and IMAP_ENCRYPTION_KEY. */
  fileserver?: FileServerAccess;
  /** Present only in HTTP mode with the Vectory SQL replica configured (read-only). */
  sql?: SqlClient;
  /** The tool profile actually registered for this server instance (set by buildMcpServer). */
  enabledTools?: EndpointDef[];
  /** The calling user's effective access profile (HTTP mode); absent = no per-user restriction. */
  access?: UserAccess;
}

export function pathParams(template: string): string[] {
  return [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
}
