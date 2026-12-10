import https from "node:https";
import tls from "node:tls";

/**
 * WebDAV client for the internal file server (IIS WebDAV, e.g. https://nfsdav.alpha-vet.local).
 * Every request carries the CALLER's own domain login (Basic over HTTPS), so the file server's
 * NTFS permissions decide what the user can see or write - the gateway never uses a shared account.
 *
 * - URLs come only from the admin-configured map (paths.ts); redirects are never followed.
 * - The internal CA (e.g. Alpha-Vet-CA2) is trusted only when the admin pasted its PEM.
 * - A 401 raises FileServerAuthError: the caller marks the stored login invalid and stops using it
 *   (no retries - a wrong/expired password retried by tools would lock the user's AD account).
 * - Listing: PROPFIND Depth 1; when the server refuses PROPFIND, the IIS directory-browsing HTML.
 */

export interface DavCredentials {
  username: string;
  password: string;
}

export interface DavEntry {
  name: string;
  isDir: boolean;
  size: number | null;
  modified: string | null;
  etag?: string;
  contentType?: string;
}

export class FileServerAuthError extends Error {}

export class FileServerHttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export interface DavOptions {
  caPem?: string;
  timeoutMs?: number;
}

interface DavResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
  truncated: boolean;
}

const agents = new Map<string, https.Agent>();
function agentFor(caPem?: string): https.Agent {
  const key = caPem?.trim() ?? "";
  let a = agents.get(key);
  if (!a) {
    a = new https.Agent({ keepAlive: true, maxSockets: 8, ...(key ? { ca: [...tls.rootCertificates, key] } : {}) });
    agents.set(key, a);
  }
  return a;
}

export function basicAuth(c: DavCredentials): string {
  return "Basic " + Buffer.from(`${c.username}:${c.password}`, "utf8").toString("base64");
}

function request(
  url: string,
  method: string,
  cred: DavCredentials,
  opts: DavOptions & { headers?: Record<string, string>; body?: Buffer | string; maxBytes?: number }
): Promise<DavResponse> {
  const u = new URL(url);
  if (u.protocol !== "https:") return Promise.reject(new Error("Only https WebDAV URLs are allowed."));
  return new Promise((resolve, reject) => {
    const req = https.request(
      u,
      {
        method,
        agent: agentFor(opts.caPem),
        headers: {
          Authorization: basicAuth(cred),
          "User-Agent": "av-mcp-gateway",
          ...(opts.body !== undefined ? { "Content-Length": String(Buffer.byteLength(opts.body)) } : {}),
          ...opts.headers,
        },
        timeout: opts.timeoutMs ?? 30_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let truncated = false;
        res.on("data", (c: Buffer) => {
          if (truncated) return;
          if (opts.maxBytes !== undefined && size + c.length > opts.maxBytes) {
            chunks.push(c.subarray(0, opts.maxBytes - size));
            size = opts.maxBytes;
            truncated = true;
            res.destroy();
            resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks), truncated });
            return;
          }
          size += c.length;
          chunks.push(c);
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks), truncated }));
        res.on("error", reject);
      }
    );
    req.on("timeout", () => req.destroy(new Error("The file server did not answer in time.")));
    req.on("error", (err: NodeJS.ErrnoException) => {
      const code = err.code ?? "";
      if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code)) {
        reject(new Error(`The file server's TLS certificate is not trusted (${code}). The admin has to paste the internal CA certificate (PEM) in the gateway settings.`));
      } else if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
        reject(new Error(`The file server name cannot be resolved from the gateway (${u.hostname}).`));
      } else if (code === "ECONNREFUSED" || code === "ETIMEDOUT" || code === "EHOSTUNREACH" || code === "ENETUNREACH") {
        reject(new Error(`The file server is not reachable from the gateway (${u.hostname}: ${code}).`));
      } else reject(err);
    });
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}

function header(r: DavResponse, name: string): string | undefined {
  const v = r.headers[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
}

function check(r: DavResponse, what: string): void {
  if (r.status === 401) {
    throw new FileServerAuthError(
      "The file server rejected the linked domain login (wrong or expired password). The gateway stopped using it so the account does not get locked; re-link it on the gateway portal."
    );
  }
  if (r.status === 403) throw new FileServerHttpError(403, `No permission on the file server for this ${what} (NTFS rights of the user's own account).`);
  if (r.status === 404) throw new FileServerHttpError(404, `The ${what} does not exist on the file server (moved or deleted?).`);
  if (r.status >= 300 && r.status < 400) throw new FileServerHttpError(r.status, `The file server redirected (${r.status}); redirects are not followed.`);
  if (r.status === 412) throw new FileServerHttpError(412, "The file changed on the file server since it was read (ETag mismatch) or already exists; nothing was overwritten.");
  if (r.status === 423) throw new FileServerHttpError(423, "The file is locked on the file server (someone is editing it).");
  if (r.status === 405 || r.status === 501) throw new FileServerHttpError(r.status, `The file server does not allow this operation on the ${what} (${r.status}; WebDAV Authoring rule missing?).`);
  if (r.status === 507) throw new FileServerHttpError(507, "The file server is out of space or over quota.");
  if (r.status < 200 || r.status >= 300) throw new FileServerHttpError(r.status, `The file server answered ${r.status} for the ${what}.`);
}

// ── PROPFIND multistatus parsing (namespace prefixes vary: D:, a:, none) ──

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function xmlDecode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : XML_ENTITIES[e.toLowerCase()] ?? _
  );
}
function prop(block: string, name: string): string | undefined {
  const m = new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, "i").exec(block);
  return m ? xmlDecode(m[1].trim()) : undefined;
}
function hrefPath(href: string): string {
  try {
    return decodeURIComponent(new URL(href, "https://x/").pathname).replace(/\/+$/, "").toLowerCase();
  } catch {
    return href.replace(/\/+$/, "").toLowerCase();
  }
}

export function parseMultistatus(xml: string, selfUrl: string): DavEntry[] {
  const self = hrefPath(selfUrl);
  const out: DavEntry[] = [];
  for (const block of xml.split(/<(?:[\w-]+:)?response[\s>]/i).slice(1)) {
    const href = prop(block, "href");
    if (!href || hrefPath(href) === self) continue;
    // Skip propstat blocks with a non-200 status (props not found) - read from the 200 one.
    const ok = block.split(/<(?:[\w-]+:)?propstat[\s>]/i).find((p) => /HTTP\/1\.\d\s+200/i.test(p)) ?? block;
    const isDir = /<(?:[\w-]+:)?collection\s*\/?>/i.test(ok);
    const last = href.replace(/\/+$/, "").split("/").pop() ?? "";
    let name: string;
    try {
      name = decodeURIComponent(last);
    } catch {
      name = last;
    }
    name = prop(ok, "displayname") || name;
    if (!name || name === "." || name === "..") continue;
    const len = prop(ok, "getcontentlength");
    const mod = prop(ok, "getlastmodified");
    const d = mod ? new Date(mod) : null;
    out.push({
      name,
      isDir,
      size: isDir || !len ? null : Number(len),
      modified: d && !Number.isNaN(d.getTime()) ? d.toISOString() : null,
      ...(prop(ok, "getetag") ? { etag: prop(ok, "getetag") } : {}),
      ...(!isDir && prop(ok, "getcontenttype") ? { contentType: prop(ok, "getcontenttype") } : {}),
    });
  }
  return out;
}

/** IIS "directory browsing" HTML (fallback when PROPFIND is refused) - ported from ProjectFlow dav-listing.ts. */
export function parseIisListing(html: string): DavEntry[] {
  const out: DavEntry[] = [];
  for (const seg of html.split(/<br\s*\/?>/i)) {
    const m = /^([\s\S]*?)<a\s+href="([^"]+)"[^>]*>[\s\S]*?<\/a>/i.exec(seg.replace(/^[\s\S]*<pre>/i, ""));
    if (!m) continue;
    const meta = m[1].trim();
    if (!meta) continue; // [To Parent Directory]
    const href = m[2];
    const isDir = /&lt;dir&gt;\s*$/i.test(meta) || href.endsWith("/");
    const sizeMatch = /(\d+)\s*$/.exec(meta);
    const last = href.replace(/\/+$/, "").split("/").pop() || "";
    let name: string;
    try {
      name = decodeURIComponent(last);
    } catch {
      continue;
    }
    if (!name || name === "." || name === "..") continue;
    const dm = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})\s*([AP]M)?/i.exec(meta.replace(/(&lt;dir&gt;|\d+)\s*$/i, "").trim());
    let modified: string | null = null;
    if (dm) {
      let h = Number(dm[4]);
      if (dm[6]) h = (h % 12) + (dm[6].toUpperCase() === "PM" ? 12 : 0);
      const d = new Date(Number(dm[3]), Number(dm[1]) - 1, Number(dm[2]), h, Number(dm[5]));
      modified = Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
    out.push({ name, isDir, size: isDir || !sizeMatch ? null : Number(sizeMatch[1]), modified });
  }
  return out;
}

const PROPFIND_BODY =
  '<?xml version="1.0" encoding="utf-8"?><D:propfind xmlns:D="DAV:"><D:prop><D:displayname/><D:resourcetype/><D:getcontentlength/><D:getlastmodified/><D:getetag/><D:getcontenttype/></D:prop></D:propfind>';

export async function listFolder(url: string, cred: DavCredentials, opts: DavOptions): Promise<DavEntry[]> {
  const r = await request(url, "PROPFIND", cred, {
    ...opts,
    headers: { Depth: "1", "Content-Type": "application/xml; charset=utf-8" },
    body: PROPFIND_BODY,
    maxBytes: 20 * 1024 * 1024,
  });
  if (r.status === 207) return parseMultistatus(r.body.toString("utf8"), url);
  if (r.status === 405 || r.status === 501 || r.status === 403) {
    // PROPFIND refused (no WebDAV Authoring rule for reading): IIS directory browsing.
    const g = await request(url, "GET", cred, { ...opts, maxBytes: 20 * 1024 * 1024 });
    check(g, "folder");
    if (!/text\/html/i.test(header(g, "content-type") ?? "")) throw new Error("The file server returned a file, not a folder listing.");
    return parseIisListing(g.body.toString("utf8"));
  }
  check(r, "folder");
  throw new FileServerHttpError(r.status, `Unexpected file server answer to PROPFIND (${r.status}).`);
}

/** Properties of one item (Depth 0): exists?, folder?, etag. Null when it does not exist. */
export async function stat(url: string, cred: DavCredentials, opts: DavOptions): Promise<(DavEntry & { exists: true }) | null> {
  const r = await request(url, "PROPFIND", cred, {
    ...opts,
    headers: { Depth: "0", "Content-Type": "application/xml; charset=utf-8" },
    body: PROPFIND_BODY,
    maxBytes: 1024 * 1024,
  });
  if (r.status === 404) return null;
  if (r.status === 207) {
    // Depth 0 returns only the item itself; parse it by pretending the self href is something else.
    const [e] = parseMultistatus(r.body.toString("utf8"), "https://x/\u0000");
    return e ? { ...e, exists: true } : null;
  }
  if (r.status === 405 || r.status === 501) {
    const h = await request(url, "HEAD", cred, opts);
    if (h.status === 404) return null;
    check(h, "item");
    const len = header(h, "content-length");
    const mod = header(h, "last-modified");
    return {
      exists: true,
      name: decodeURIComponent(url.replace(/\/+$/, "").split("/").pop() ?? ""),
      isDir: /text\/html/i.test(header(h, "content-type") ?? "") && url.endsWith("/"),
      size: len ? Number(len) : null,
      modified: mod ? new Date(mod).toISOString() : null,
      ...(header(h, "etag") ? { etag: header(h, "etag") } : {}),
    };
  }
  check(r, "item");
  return null;
}

export async function getFile(
  url: string,
  cred: DavCredentials,
  opts: DavOptions & { maxBytes: number }
): Promise<{ body: Buffer; truncated: boolean; contentType: string; etag?: string; modified?: string }> {
  const r = await request(url, "GET", cred, opts);
  check(r, "file");
  const mod = header(r, "last-modified");
  return {
    body: r.body,
    truncated: r.truncated,
    contentType: (header(r, "content-type") ?? "application/octet-stream").split(";")[0].trim(),
    ...(header(r, "etag") ? { etag: header(r, "etag") } : {}),
    ...(mod ? { modified: new Date(mod).toISOString() } : {}),
  };
}

/**
 * Upload with optimistic concurrency: `ifMatch` (overwrite exactly that version) or
 * create-only (If-None-Match: *). Returns the new ETag when the server sends one.
 */
export async function putFile(
  url: string,
  cred: DavCredentials,
  body: Buffer,
  cond: { ifMatch: string } | { createOnly: true },
  opts: DavOptions
): Promise<{ status: number; etag?: string }> {
  const r = await request(url, "PUT", cred, {
    ...opts,
    timeoutMs: Math.max(opts.timeoutMs ?? 30_000, 120_000),
    headers: { "Content-Type": "application/octet-stream", ...("ifMatch" in cond ? { "If-Match": cond.ifMatch } : { "If-None-Match": "*" }) },
    body,
  });
  check(r, "file");
  return { status: r.status, ...(header(r, "etag") ? { etag: header(r, "etag") } : {}) };
}

export async function makeFolder(url: string, cred: DavCredentials, opts: DavOptions): Promise<void> {
  const r = await request(url, "MKCOL", cred, opts);
  if (r.status === 405) throw new FileServerHttpError(405, "A folder or file with this name already exists (or MKCOL is not allowed).");
  check(r, "folder");
}

/** Login test for the portal: PROPFIND Depth 0 on a root. Throws a readable Hungarian error. */
export async function verifyLogin(url: string, cred: DavCredentials, opts: DavOptions): Promise<void> {
  const r = await request(url, "PROPFIND", cred, {
    ...opts,
    timeoutMs: 15_000,
    headers: { Depth: "0", "Content-Type": "application/xml; charset=utf-8" },
    body: PROPFIND_BODY,
    maxBytes: 1024 * 1024,
  });
  if (r.status === 401) throw new Error("A fájlszerver elutasította a belépést: hibás felhasználónév vagy jelszó (vagy lejárt jelszó).");
  // 403/404 on the root still proves the login itself worked.
  if (r.status === 207 || r.status === 200 || r.status === 403 || r.status === 404 || r.status === 405) return;
  throw new Error(`A fájlszerver váratlan választ adott (${r.status}).`);
}
