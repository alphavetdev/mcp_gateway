import { z } from "zod";
import type { EndpointDef, ToolContext } from "../types.js";
import { extractContent } from "../../content/extract.js";
import { parseUncPath, uncChild, webdavRoot, webdavRoots, webdavUrl } from "../../fileserver/paths.js";
import {
  FileServerAuthError,
  getFile,
  listFolder,
  makeFolder,
  putFile,
  stat,
  type DavCredentials,
  type DavEntry,
  type DavOptions,
} from "../../fileserver/client.js";

/**
 * Internal file server through its IIS WebDAV (provider "fileserver") - the same access ProjectFlow
 * (feladatkezelo) uses in the browser, here server-side with the CALLER's own linked domain login,
 * so NTFS permissions apply per user. Paths are UNC (\\nfs\Iktatás\...); only servers / UNC prefixes
 * configured by the admin are reachable. Toolset fileserver reads; fileserver-write uploads
 * (create-only or ETag-guarded overwrite) and creates folders - never deletes, moves or renames.
 */

const NOT_AVAILABLE = "The file server is not available on this gateway (no WebDAV address configured by the admin, IMAP_ENCRYPTION_KEY not set, or stdio mode).";

function access(ctx: ToolContext) {
  if (!ctx.fileserver) throw new Error(NOT_AVAILABLE);
  return ctx.fileserver;
}

/** Runs a WebDAV call with the caller's login; a 401 invalidates the stored login (no retry -> no AD lockout). */
async function withLogin<T>(ctx: ToolContext, fn: (cred: DavCredentials, opts: DavOptions) => Promise<T>): Promise<T> {
  const fsx = access(ctx);
  const cred = fsx.credentials();
  try {
    return await fn(cred, { caPem: fsx.caPem });
  } catch (err) {
    if (err instanceof FileServerAuthError) fsx.markInvalid();
    throw err;
  }
}

function resolve(ctx: ToolContext, input: string): string {
  return parseUncPath(input, access(ctx).drives).path;
}

const pathInput = (what: string) =>
  z.string().min(3).describe(`${what} as a UNC path, e.g. \\\\nfs\\Iktatás\\2025 (a configured drive letter like P:\\... also works; list-fileserver-roots shows the roots)`);

function sortEntries(list: DavEntry[]): DavEntry[] {
  return [...list].sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name, "hu") : a.isDir ? -1 : 1));
}

function wildcard(q: string): RegExp {
  const esc = q.trim().replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(q.includes("*") || q.includes("?") ? `^${esc}$` : esc, "i");
}

export const fileserverEndpoints: EndpointDef[] = [
  {
    name: "list-fileserver-roots",
    description:
      "List the internal file server roots (UNC paths such as \\\\nfs or \\\\alpha-vet.local\\dfs\\Iktatas) reachable through this gateway, the configured drive letters, and whether the caller's domain login is linked. Start here before browsing. The file server decides with the user's OWN Windows (NTFS) permissions what they can see.",
    toolset: "fileserver",
    provider: "fileserver",
    scopes: [],
    method: "GET",
    path: "fileserver://roots",
    resourceType: "fileServer",
    handler: async (_args, ctx) => {
      const fsx = access(ctx);
      const login = fsx.info();
      return {
        roots: webdavRoots(fsx.map).map((r) => r.path),
        driveLetters: [...fsx.drives].flatMap(([letter, targets]) => targets.map((t) => ({ letter: `${letter}:`, path: t }))),
        login: login
          ? { linked: true, username: login.username, ...(login.invalidSince ? { invalidSince: login.invalidSince, note: `Rejected by the file server - the user must re-link it at ${fsx.connectUrl}` } : {}) }
          : { linked: false, note: `The user has to link their domain login on the gateway portal first: ${fsx.connectUrl}` },
      };
    },
  },
  {
    name: "list-fileserver-folder",
    description:
      "List one folder of the internal file server (folders first, then files with size, last modified time and etag). Use the returned `path` values for subfolders and files. When truncated=true call again with cursor=nextCursor.",
    toolset: "fileserver",
    provider: "fileserver",
    scopes: [],
    method: "GET",
    path: "fileserver://folder",
    resourceType: "fileServerFolder",
    extraInput: {
      path: pathInput("Folder"),
      maxItems: z.number().int().positive().optional().describe("Max entries to return (default 100)"),
      cursor: z.string().optional().describe("nextCursor from a previous call"),
    },
    auditRead: (args) => ({ graphEndpoint: `fileserver:${String(args.path ?? "")}` }),
    handler: async (args, ctx) => {
      const p = resolve(ctx, args.path);
      const url = webdavUrl(p, access(ctx).map, true);
      const all = sortEntries(await withLogin(ctx, (c, o) => listFolder(url, c, o)));
      const max = Math.min(Number(args.maxItems) || 100, ctx.config.maxPageItems);
      const start = Math.max(0, Number(args.cursor) || 0);
      const page = all.slice(start, start + max);
      const truncated = start + max < all.length;
      return {
        path: p,
        total: all.length,
        items: page.map((e) => ({ ...e, path: uncChild(p, e.name) })),
        truncated,
        ...(truncated ? { nextCursor: String(start + max) } : {}),
      };
    },
  },
  {
    name: "search-fileserver",
    description:
      "Search file and folder NAMES under a folder of the internal file server (recursive, bounded: default 3 levels, max 300 folders visited). `query` is a case-insensitive substring, or a wildcard pattern with * and ? (e.g. *.pdf, 0005-25*). Does not search inside file contents. Optional modifiedAfter (YYYY-MM-DD).",
    toolset: "fileserver",
    provider: "fileserver",
    scopes: [],
    method: "GET",
    path: "fileserver://search",
    resourceType: "fileServerFolder",
    extraInput: {
      path: pathInput("Folder to search under"),
      query: z.string().min(1).describe("Name contains this text, or a wildcard pattern (*.xlsx)"),
      maxDepth: z.number().int().min(1).max(8).optional().describe("How many folder levels deep (default 3, max 8)"),
      maxResults: z.number().int().positive().optional().describe("Max matches (default 50)"),
      modifiedAfter: z.string().optional().describe("Only items modified on or after this date (YYYY-MM-DD)"),
      foldersOnly: z.boolean().optional().describe("Only folders"),
      filesOnly: z.boolean().optional().describe("Only files"),
    },
    auditRead: (args) => ({ graphEndpoint: `fileserver:${String(args.path ?? "")}` }),
    handler: async (args, ctx) => {
      if (args.modifiedAfter !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(args.modifiedAfter)) throw new Error("modifiedAfter must be YYYY-MM-DD.");
      const root = resolve(ctx, args.path);
      const map = access(ctx).map;
      const re = wildcard(String(args.query));
      const maxDepth = Number(args.maxDepth) || 3;
      const maxResults = Math.min(Number(args.maxResults) || 50, ctx.config.maxPageItems);
      const after = args.modifiedAfter ? new Date(args.modifiedAfter + "T00:00:00Z").getTime() : null;
      const MAX_FOLDERS = 300;
      const matches: (DavEntry & { path: string })[] = [];
      const queue: { path: string; depth: number }[] = [{ path: root, depth: 0 }];
      let visited = 0;
      const skipped: string[] = [];
      while (queue.length && matches.length < maxResults && visited < MAX_FOLDERS) {
        const cur = queue.shift()!;
        visited++;
        let entries: DavEntry[];
        try {
          entries = await withLogin(ctx, (c, o) => listFolder(webdavUrl(cur.path, map, true), c, o));
        } catch (err) {
          if (err instanceof FileServerAuthError || cur.depth === 0) throw err;
          skipped.push(cur.path); // no permission on a subfolder: keep searching the rest
          continue;
        }
        for (const e of sortEntries(entries)) {
          const p = uncChild(cur.path, e.name);
          if (e.isDir && cur.depth + 1 < maxDepth) queue.push({ path: p, depth: cur.depth + 1 });
          if (args.foldersOnly && !e.isDir) continue;
          if (args.filesOnly && e.isDir) continue;
          if (after !== null && (!e.modified || new Date(e.modified).getTime() < after)) continue;
          if (re.test(e.name)) {
            matches.push({ ...e, path: p });
            if (matches.length >= maxResults) break;
          }
        }
      }
      const incomplete = queue.length > 0;
      return {
        path: root,
        query: args.query,
        count: matches.length,
        items: matches,
        foldersVisited: visited,
        ...(skipped.length ? { skippedFolders: skipped.slice(0, 20), skippedNote: "No access (or error) on these subfolders." } : {}),
        ...(incomplete ? { note: `Search stopped (result or ${MAX_FOLDERS}-folder limit). Narrow the folder or the query for more.` } : {}),
      };
    },
  },
  {
    name: "get-fileserver-item-info",
    description:
      "Metadata of one file or folder on the internal file server: exists, folder or file, size, last modified, etag. Use the etag as ifMatch when overwriting the file with upload-fileserver-file.",
    toolset: "fileserver",
    provider: "fileserver",
    scopes: [],
    method: "GET",
    path: "fileserver://item",
    resourceType: "fileServerItem",
    extraInput: { path: pathInput("File or folder") },
    auditRead: (args) => ({ graphEndpoint: `fileserver:${String(args.path ?? "")}` }),
    handler: async (args, ctx) => {
      const p = resolve(ctx, args.path);
      const map = access(ctx).map;
      const asFile = await withLogin(ctx, (c, o) => stat(webdavUrl(p, map, false), c, o));
      const item = asFile ?? (await withLogin(ctx, (c, o) => stat(webdavUrl(p, map, true), c, o)));
      if (!item) return { path: p, exists: false };
      return { path: p, ...item, name: p.split("\\").pop() };
    },
  },
  {
    name: "get-fileserver-file-content",
    description:
      "Read a file from the internal file server as text (PDF, Word, Excel, PowerPoint, text/CSV/HTML/JSON) or base64 for other types, plus its etag and last modified time. Large files are cut at the gateway's download limit (truncated=true).",
    toolset: "fileserver",
    provider: "fileserver",
    scopes: [],
    method: "GET",
    path: "fileserver://file",
    resourceType: "fileServerFile",
    binary: true,
    extraInput: { path: pathInput("File") },
    auditRead: (args) => ({ graphEndpoint: `fileserver:${String(args.path ?? "")}` }),
    handler: async (args, ctx) => {
      const p = resolve(ctx, args.path);
      const url = webdavUrl(p, access(ctx).map, false);
      const f = await withLogin(ctx, (c, o) => getFile(url, c, { ...o, maxBytes: ctx.config.maxDownloadBytes }));
      if (/text\/html/i.test(f.contentType) && /<pre>[\s\S]*<A HREF=/i.test(f.body.toString("utf8", 0, 4000))) {
        throw new Error("This path is a folder - use list-fileserver-folder.");
      }
      const name = p.split("\\").pop();
      const content = await extractContent(f.body, f.contentType, name, f.truncated);
      return { path: p, ...(f.etag ? { etag: f.etag } : {}), ...(f.modified ? { modified: f.modified } : {}), ...content };
    },
  },
];

export const fileserverWriteEndpoints: EndpointDef[] = [
  {
    name: "upload-fileserver-file",
    description:
      "WRITE: save a file on the internal file server with the user's own domain login. New file: pass overwrite=false (default) - fails if the name already exists. Overwrite: pass the file's current etag as ifMatch (from get-fileserver-file-content / get-fileserver-item-info) - fails if someone changed the file since. Content: `text` (saved as UTF-8) or `base64`. Never deletes, moves or renames. Requires confirm=true: tell the user the exact path first.",
    toolset: "fileserver-write",
    write: true,
    provider: "fileserver",
    scopes: [],
    method: "POST",
    path: "fileserver://file",
    resourceType: "fileServerFile",
    confirmRequired: true,
    extraInput: {
      path: pathInput("Target file (full path including the file name)"),
      text: z.string().optional().describe("File content as text (saved as UTF-8)"),
      base64: z.string().optional().describe("File content as base64 (for binary files such as .xlsx, .docx, .pdf)"),
      ifMatch: z.string().optional().describe("Overwrite only this version: the file's current etag"),
    },
    handler: async (args, ctx) => {
      const p = resolve(ctx, args.path);
      if (p.replace(/^\\\\/, "").split("\\").filter(Boolean).length < 3) throw new Error("Give the full file path (\\\\server\\share\\...\\name.ext).");
      if ((args.text === undefined) === (args.base64 === undefined)) throw new Error("Pass exactly one of text or base64.");
      const body = args.text !== undefined ? Buffer.from(String(args.text), "utf8") : Buffer.from(String(args.base64), "base64");
      if (body.length > ctx.config.maxDownloadBytes) throw new Error(`The file is too large (max ${ctx.config.maxDownloadBytes} bytes).`);
      const url = webdavUrl(p, access(ctx).map, false);
      const cond = args.ifMatch ? { ifMatch: String(args.ifMatch) } : ({ createOnly: true } as const);
      const r = await withLogin(ctx, (c, o) => putFile(url, c, body, cond, o));
      return { ok: true, path: p, created: r.status === 201, sizeBytes: body.length, ...(r.etag ? { etag: r.etag } : {}) };
    },
    auditWrite: (args, result) => ({ graphEndpoint: `fileserver:${String(args.path ?? "")}`, subject: String(args.path ?? ""), result: result?.ok ? `${result.created ? "created" : "overwritten"} ${result.sizeBytes} bytes` : "error" }),
  },
  {
    name: "create-fileserver-folder",
    description: "WRITE: create a new folder on the internal file server with the user's own domain login (the parent folder must exist). Requires confirm=true: tell the user the exact path first.",
    toolset: "fileserver-write",
    write: true,
    provider: "fileserver",
    scopes: [],
    method: "POST",
    path: "fileserver://folder",
    resourceType: "fileServerFolder",
    confirmRequired: true,
    extraInput: { path: pathInput("New folder (full path)") },
    handler: async (args, ctx) => {
      const p = resolve(ctx, args.path);
      const map = access(ctx).map;
      const root = webdavRoot(p, map);
      if (!root || p.toLowerCase() === root.toLowerCase() || p.replace(/^\\\\/, "").split("\\").filter(Boolean).length < 3) {
        throw new Error("Give a folder path inside a share (\\\\server\\share\\new folder).");
      }
      await withLogin(ctx, (c, o) => makeFolder(webdavUrl(p, map, true), c, o));
      return { ok: true, path: p };
    },
    auditWrite: (args, result) => ({ graphEndpoint: `fileserver:${String(args.path ?? "")}`, subject: String(args.path ?? ""), result: result?.ok ? "folder created" : "error" }),
  },
];
