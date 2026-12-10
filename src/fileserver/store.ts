import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Each Microsoft 365 user links their OWN domain login for the internal file server on the
 * portal (one per user). Stored per Entra object id in data/fileserver-logins.json; the password
 * is AES-256-GCM encrypted under the same env-only key as IMAP (IMAP_ENCRYPTION_KEY). The
 * password never passes through an MCP tool and is never sent back to the browser.
 *
 * `invalidSince`: set when the file server answered 401 - the login is then not used again
 * until the user re-links it (retrying a wrong/expired password would lock the AD account).
 */

export interface FileServerLoginInfo {
  username: string;
  connectedAt: string;
  invalidSince?: string;
}

interface Stored extends FileServerLoginInfo {
  oid: string;
  secret: string;
}

export class FileServerStore {
  private logins: Stored[] = [];
  private file: string;

  constructor(private getKey: () => string, dataDir: string) {
    this.file = path.join(dataDir, "fileserver-logins.json");
    fs.mkdirSync(dataDir, { recursive: true });
    if (fs.existsSync(this.file)) {
      try {
        this.logins = JSON.parse(fs.readFileSync(this.file, "utf8")) as Stored[];
      } catch {
        /* corrupted store - start empty */
      }
    }
  }

  private key(): Buffer {
    const k = this.getKey();
    if (k.length < 16) throw new Error("The file server is not configured on this gateway (IMAP_ENCRYPTION_KEY missing).");
    return crypto.createHash("sha256").update("fileserver:" + k).digest();
  }

  private encrypt(plain: string): string {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv("aes-256-gcm", this.key(), iv);
    const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), enc]).toString("base64");
  }

  private decrypt(secret: string): string {
    const buf = Buffer.from(secret, "base64");
    const d = crypto.createDecipheriv("aes-256-gcm", this.key(), buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(12, 28));
    try {
      return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString("utf8");
    } catch {
      throw new Error("The stored file server password cannot be decrypted (encryption key changed?) - re-link the login on the gateway portal.");
    }
  }

  private persist(): void {
    fs.writeFileSync(this.file, JSON.stringify(this.logins, null, 2), { encoding: "utf8", mode: 0o600 });
  }

  info(oid: string): FileServerLoginInfo | null {
    const s = this.logins.find((l) => l.oid === oid);
    return s ? { username: s.username, connectedAt: s.connectedAt, ...(s.invalidSince ? { invalidSince: s.invalidSince } : {}) } : null;
  }

  count(): number {
    return this.logins.length;
  }

  /** Decrypted login for a tool call; refuses an invalidated one. */
  credentials(oid: string, connectUrl: string): { username: string; password: string } {
    const s = this.logins.find((l) => l.oid === oid);
    if (!s) throw new Error(`The user has not linked their domain login for the file server yet. They can do it on the gateway portal: ${connectUrl}`);
    if (s.invalidSince) {
      throw new Error(
        `The file server rejected the user's linked domain login on ${s.invalidSince} (password changed or expired), so the gateway stopped using it. The user has to re-link it on the gateway portal: ${connectUrl}`
      );
    }
    return { username: s.username, password: this.decrypt(s.secret) };
  }

  /** Stores (replaces) the user's login; the caller has already verified it. */
  set(oid: string, username: string, password: string): FileServerLoginInfo {
    const s: Stored = { oid, username, connectedAt: new Date().toISOString(), secret: this.encrypt(password) };
    this.logins = [...this.logins.filter((l) => l.oid !== oid), s];
    this.persist();
    return { username, connectedAt: s.connectedAt };
  }

  markInvalid(oid: string): void {
    const s = this.logins.find((l) => l.oid === oid);
    if (!s || s.invalidSince) return;
    s.invalidSince = new Date().toISOString();
    this.persist();
  }

  remove(oid: string): number {
    const before = this.logins.length;
    this.logins = this.logins.filter((l) => l.oid !== oid);
    if (this.logins.length !== before) this.persist();
    return before - this.logins.length;
  }
}
