/**
 * File-server paths (\\server\share\...) -> WebDAV URLs. Ported from ProjectFlow
 * (feladatkezelo src/lib/file-links/unc.ts) so the admin can paste the SAME lines as on
 * ProjectFlow's "Fájlszerver: WebDAV-címek" / "meghajtóbetűk" cards:
 *   webdav map: one per line, "nfs = https://nfsdav.alpha-vet.local" (server name) or
 *               "\\alpha-vet.local\dfs\Iktatas = https://.../Iktatás" (UNC prefix, longest wins)
 *   drive map:  one per line, "P: = \\nfs\Iktatás"
 *
 * Security: URLs are ONLY built from the admin-configured map, so a tool can never make the
 * gateway (with the user's domain password) talk to any other host. "..", "." and device
 * paths are refused; segments are percent-encoded one by one.
 */

export interface ParsedUnc {
  /** Normalized path: \\host\share\folder\file.xlsx */
  path: string;
  /** Lower-case server name. */
  host: string;
  /** Last segment. */
  name: string;
}

export type DriveMap = Map<string, string[]>;
/** Key: lower-case server name, or lower-case normalized UNC prefix. Value: https base without trailing slash. */
export type WebdavMap = Map<string, string>;

function normalizeInput(input: string): string {
  let s = String(input || "").trim().replace(/^"+|"+$/g, "").trim();
  if (/^file:/i.test(s)) {
    s = s.replace(/^file:\/*/i, "");
    try {
      s = decodeURIComponent(s);
    } catch {
      /* keep as is */
    }
    if (!/^[a-z]:([\\/]|$)/i.test(s)) s = "\\\\" + s.replace(/^[\\/]+/, "");
  }
  return s.replace(/\//g, "\\");
}

/** User/AI input -> normalized UNC path. Accepts \\srv\share\..., //srv/share/..., file://..., and P:\... when P: is mapped. */
export function parseUncPath(input: string, drives?: DriveMap): ParsedUnc {
  let s = normalizeInput(input);
  if (!s) throw new Error("Path is required (e.g. \\\\nfs\\Iktatás\\2025\\file.pdf).");
  const drive = /^([a-z]):(\\|$)/i.exec(s);
  if (drive) {
    const letter = drive[1].toUpperCase();
    const targets = drives?.get(letter) ?? [];
    if (targets.length > 1) throw new Error(`Drive ${letter}: can mean several shares (${targets.join(", ")}); give the full \\\\server\\share path.`);
    if (!targets[0]) {
      const known = drives?.size ? ` Configured letters: ${[...drives.keys()].map((l) => `${l}:`).join(", ")}.` : "";
      throw new Error(`Drive ${letter}: is not configured on the gateway.${known} Give the full \\\\server\\share path (list-fileserver-roots shows the roots).`);
    }
    s = targets[0] + "\\" + s.slice(2).replace(/^\\+/, "");
  }
  if (!s.startsWith("\\\\")) throw new Error("Give a network path: \\\\server\\share\\... (list-fileserver-roots shows the roots).");
  if (/[\x00-\x1f<>|*?"]/.test(s)) throw new Error("The path contains a character that is not allowed.");
  const parts = s.slice(2).split("\\").filter((p) => p.length > 0);
  if (parts.length < 1) throw new Error("The path needs at least the server name.");
  const host = parts[0].toLowerCase();
  if (host === "?" || host === "." || parts.some((p) => p === ".." || p === "." || /^\.+$/.test(p.trim()))) {
    throw new Error("This path is not allowed.");
  }
  if (!/^[a-z0-9._-]+$/i.test(parts[0])) throw new Error("Invalid server name in the path.");
  const path = "\\\\" + parts.join("\\");
  if (path.length > 1000) throw new Error("The path is too long (max 1000 characters).");
  return { path, host, name: parts[parts.length - 1] };
}

const isPrefixKey = (k: string) => /^\\\\[^\\]+\\[^\\]/.test(k.trim());

function webdavKeyError(raw: string): string | null {
  const k = raw.trim();
  if (isPrefixKey(k)) {
    try {
      parseUncPath(k);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }
  return /^[a-z0-9._-]+$/i.test(k.replace(/^\\+/, "")) ? null : "Server name or \\\\server\\share prefix expected.";
}

function normalizeWebdavKey(raw: string): string {
  const k = raw.trim();
  return isPrefixKey(k) ? parseUncPath(k).path.toLowerCase() : k.replace(/^\\+/, "").toLowerCase();
}

/** Error text for an https base URL, or null. */
export function webdavBaseError(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return "Érvénytelen cím (pl. https://nfsdav.alpha-vet.local).";
  }
  if (u.protocol !== "https:") return "Csak https-cím adható meg (a jelszó Basic-belépéssel megy).";
  if (u.username || u.password) return "A cím nem tartalmazhat felhasználónevet vagy jelszót.";
  if (u.search || u.hash) return "A cím nem tartalmazhat ? vagy # részt.";
  return null;
}

/** Line-by-line validation for the admin UI; returns the error messages (empty = all good). */
export function webdavMapErrors(raw: string): string[] {
  const errs: string[] = [];
  String(raw || "")
    .split(/\r?\n/)
    .forEach((line, i) => {
      if (!line.trim()) return;
      const m = /^\s*(.+?)\s*=\s*(\S+)\s*$/.exec(line);
      if (!m) return void errs.push(`${i + 1}. sor: „szerver = https://…” formátum kell.`);
      const e = webdavKeyError(m[1]) ?? webdavBaseError(m[2]);
      if (e) errs.push(`${i + 1}. sor: ${e}`);
    });
  return errs;
}

export function parseWebdavMap(raw: string | null | undefined): WebdavMap {
  const map: WebdavMap = new Map();
  for (const line of String(raw || "").split(/\r?\n/)) {
    const m = /^\s*(.+?)\s*=\s*(\S+)\s*$/.exec(line);
    if (!m || webdavKeyError(m[1]) || webdavBaseError(m[2])) continue;
    const key = normalizeWebdavKey(m[1]);
    if (map.has(key)) continue;
    const u = new URL(m[2]);
    map.set(key, `${u.origin}${u.pathname}`.replace(/\/+$/, ""));
  }
  return map;
}

export function driveMapErrors(raw: string): string[] {
  const errs: string[] = [];
  String(raw || "")
    .split(/\r?\n/)
    .forEach((line, i) => {
      if (!line.trim()) return;
      const m = /^\s*([a-z])\s*:?\s*=\s*(.+?)\s*$/i.exec(line);
      if (!m) return void errs.push(`${i + 1}. sor: „P: = \\\\szerver\\megosztás” formátum kell.`);
      try {
        if (parseUncPath(m[2]).path.split("\\").filter(Boolean).length < 2) errs.push(`${i + 1}. sor: a szerver és a megosztás neve is kell.`);
      } catch (e) {
        errs.push(`${i + 1}. sor: ${e instanceof Error ? e.message : String(e)}`);
      }
    });
  return errs;
}

export function parseDriveMap(raw: string | null | undefined): DriveMap {
  const map: DriveMap = new Map();
  for (const line of String(raw || "").split(/\r?\n/)) {
    const m = /^\s*([a-z])\s*:?\s*=\s*(.+?)\s*$/i.exec(line);
    if (!m) continue;
    let path: string;
    try {
      path = parseUncPath(m[2]).path;
    } catch {
      continue;
    }
    if (path.split("\\").filter(Boolean).length < 2) continue;
    const letter = m[1].toUpperCase();
    const list = map.get(letter) ?? [];
    if (!list.some((t) => t.toLowerCase() === path.toLowerCase())) list.push(path);
    map.set(letter, list);
  }
  return map;
}

function matchPrefix(path: string, map: WebdavMap): string | null {
  const low = path.toLowerCase();
  let best: string | null = null;
  for (const k of map.keys()) {
    if (!isPrefixKey(k)) continue;
    if ((low === k || low.startsWith(k + "\\")) && (!best || k.length > best.length)) best = k;
  }
  return best;
}

/** The highest path one can browse to for this path (matching UNC prefix, or \\server), with its original casing; null when unmapped. */
export function webdavRoot(path: string, map: WebdavMap): string | null {
  const clean = path.replace(/\\+$/, "");
  const prefix = matchPrefix(clean, map);
  if (prefix) return clean.slice(0, prefix.length);
  const parts = clean.replace(/^\\\\/, "").split("\\").filter(Boolean);
  if (parts.length < 1 || !map.has(parts[0].toLowerCase())) return null;
  return "\\\\" + parts[0];
}

/**
 * \\server\share\... -> WebDAV URL. `folder` adds the trailing slash (collections). Throws
 * when the path is not under any configured server/prefix.
 */
export function webdavUrl(path: string, map: WebdavMap, folder: boolean): string {
  const clean = path.replace(/\\+$/, "");
  const prefix = matchPrefix(clean, map);
  let base: string | undefined;
  let rest: string[];
  if (prefix) {
    base = map.get(prefix);
    rest = clean.slice(prefix.length).split("\\").filter(Boolean);
  } else {
    const parts = clean.replace(/^\\\\/, "").split("\\").filter(Boolean);
    base = map.get((parts[0] ?? "").toLowerCase());
    rest = parts.slice(1);
  }
  if (!base) {
    throw new Error(`This path is not on a file server configured on the gateway: ${path}. Call list-fileserver-roots for the allowed roots.`);
  }
  const url = [base, ...rest.map(encodeURIComponent)].join("/");
  return folder || rest.length === 0 ? `${url}/` : url;
}

/** \\a\b + name -> \\a\b\name */
export function uncChild(parent: string, name: string): string {
  return `${parent.replace(/\\+$/, "")}\\${name}`;
}

/** Configured roots as UNC paths (for list-fileserver-roots / portal), with their WebDAV base. */
export function webdavRoots(map: WebdavMap): { path: string; url: string }[] {
  return [...map.entries()].map(([k, url]) => ({ path: isPrefixKey(k) ? k : `\\\\${k}`, url: `${url}/` }));
}
