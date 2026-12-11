import { connect, type Socket } from "node:net";

/**
 * A small D-Bus client for exactly what the agent needs from systemd: method calls with string arguments over the
 * user manager's private socket (a peer-to-peer connection without a bus daemon), plus the reply types systemd
 * answers with (strings, object paths, arrays, structs, dictionaries, variants). No dependencies, no signals.
 * Wire format: https://dbus.freedesktop.org/doc/dbus-specification.html#message-protocol-marshaling
 */
export class DBusError extends Error {
  constructor(readonly code: "CONNECT" | "AUTH" | "TIMEOUT" | "PROTOCOL" | "REMOTE", message: string, readonly remote?: string) {
    super(message);
  }
}

export type DBusValue = string | number | bigint | boolean | DBusValue[] | { [key: string]: DBusValue } | { variant: DBusValue; sig: string };

/* ---------- unmarshalling ---------- */

class Reader {
  off = 0;
  constructor(readonly buf: Buffer, readonly le: boolean) {}
  align(n: number): void {
    this.off = Math.ceil(this.off / n) * n;
    if (this.off > this.buf.length) throw new DBusError("PROTOCOL", "message too short");
  }
  need(n: number): void {
    if (this.off + n > this.buf.length) throw new DBusError("PROTOCOL", "message too short");
  }
  u8(): number { this.need(1); return this.buf[this.off++]!; }
  u16(): number { this.align(2); this.need(2); const v = this.le ? this.buf.readUInt16LE(this.off) : this.buf.readUInt16BE(this.off); this.off += 2; return v; }
  i16(): number { this.align(2); this.need(2); const v = this.le ? this.buf.readInt16LE(this.off) : this.buf.readInt16BE(this.off); this.off += 2; return v; }
  u32(): number { this.align(4); this.need(4); const v = this.le ? this.buf.readUInt32LE(this.off) : this.buf.readUInt32BE(this.off); this.off += 4; return v; }
  i32(): number { this.align(4); this.need(4); const v = this.le ? this.buf.readInt32LE(this.off) : this.buf.readInt32BE(this.off); this.off += 4; return v; }
  u64(): bigint { this.align(8); this.need(8); const v = this.le ? this.buf.readBigUInt64LE(this.off) : this.buf.readBigUInt64BE(this.off); this.off += 8; return v; }
  i64(): bigint { this.align(8); this.need(8); const v = this.le ? this.buf.readBigInt64LE(this.off) : this.buf.readBigInt64BE(this.off); this.off += 8; return v; }
  f64(): number { this.align(8); this.need(8); const v = this.le ? this.buf.readDoubleLE(this.off) : this.buf.readDoubleBE(this.off); this.off += 8; return v; }
  str(): string {
    const n = this.u32();
    this.need(n + 1);
    const s = this.buf.toString("utf8", this.off, this.off + n);
    this.off += n + 1; // the terminating NUL
    return s;
  }
  sig(): string {
    const n = this.u8();
    this.need(n + 1);
    const s = this.buf.toString("latin1", this.off, this.off + n);
    this.off += n + 1;
    return s;
  }
}

/** Length of the single complete type that starts at `s[i]`. */
function typeLen(s: string, i: number): number {
  const c = s[i];
  if (c === "a") return 1 + typeLen(s, i + 1);
  if (c === "(" || c === "{") {
    const close = c === "(" ? ")" : "}";
    let j = i + 1;
    while (s[j] !== close) {
      if (j >= s.length) throw new DBusError("PROTOCOL", `bad signature ${s}`);
      j += typeLen(s, j);
    }
    return j + 1 - i;
  }
  if (c === undefined) throw new DBusError("PROTOCOL", `bad signature ${s}`);
  return 1;
}

function readType(r: Reader, t: string): DBusValue {
  switch (t[0]) {
    case "y": return r.u8();
    case "b": return r.u32() !== 0;
    case "n": return r.i16();
    case "q": return r.u16();
    case "i": return r.i32();
    case "u": return r.u32();
    case "x": return r.i64();
    case "t": return r.u64();
    case "d": return r.f64();
    case "s": case "o": return r.str();
    case "g": return r.sig();
    case "h": return r.u32();
    case "v": {
      const sig = r.sig();
      return { variant: readType(r, sig), sig };
    }
    case "a": {
      const elem = t.slice(1);
      const n = r.u32();
      const align = elem[0] === "(" || elem[0] === "{" || elem[0] === "x" || elem[0] === "t" || elem[0] === "d" ? 8 : elem[0] === "y" || elem[0] === "g" ? 1 : elem[0] === "n" || elem[0] === "q" ? 2 : 4;
      r.align(align);
      const end = r.off + n;
      if (end > r.buf.length) throw new DBusError("PROTOCOL", "array too long");
      if (elem[0] === "{") {
        const out: { [key: string]: DBusValue } = {};
        const kt = elem.slice(1, 1 + typeLen(elem, 1));
        const vt = elem.slice(1 + kt.length, elem.length - 1);
        while (r.off < end) {
          r.align(8);
          const k = readType(r, kt);
          out[String(k)] = readType(r, vt);
        }
        return out;
      }
      const out: DBusValue[] = [];
      while (r.off < end) out.push(readType(r, elem));
      return out;
    }
    case "(": {
      r.align(8);
      const out: DBusValue[] = [];
      let i = 1;
      while (t[i] !== ")") {
        const n = typeLen(t, i);
        out.push(readType(r, t.slice(i, i + n)));
        i += n;
      }
      return out;
    }
    default:
      throw new DBusError("PROTOCOL", `unsupported type ${t}`);
  }
}

/** Reads a message body as the values of the given signature. */
export function readBody(body: Buffer, signature: string, le = true): DBusValue[] {
  const r = new Reader(body, le);
  const out: DBusValue[] = [];
  for (let i = 0; i < signature.length; ) {
    const n = typeLen(signature, i);
    out.push(readType(r, signature.slice(i, i + n)));
    i += n;
  }
  return out;
}

/* ---------- marshalling (requests only need strings, object paths, signatures and uint32) ---------- */

class Writer {
  readonly bytes: number[] = [];
  align(n: number): void { while (this.bytes.length % n !== 0) this.bytes.push(0); }
  u8(v: number): void { this.bytes.push(v & 0xff); }
  u32(v: number): void { this.align(4); this.bytes.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff); }
  str(s: string): void {
    const b = Buffer.from(s, "utf8");
    this.u32(b.length);
    for (const x of b) this.bytes.push(x);
    this.bytes.push(0);
  }
  strArray(a: string[]): void {
    this.u32(0);
    const at = this.bytes.length - 4;
    for (const x of a) this.str(x);
    const n = this.bytes.length - at - 4;
    this.bytes[at] = n & 0xff; this.bytes[at + 1] = (n >>> 8) & 0xff; this.bytes[at + 2] = (n >>> 16) & 0xff; this.bytes[at + 3] = (n >>> 24) & 0xff;
  }
  sig(s: string): void {
    this.u8(s.length);
    for (const c of s) this.bytes.push(c.charCodeAt(0));
    this.bytes.push(0);
  }
  get length(): number { return this.bytes.length; }
}

export interface CallSpec {
  destination?: string;
  path: string;
  iface: string;
  member: string;
  /** signature of the arguments: "s", "o" and "as" are supported */
  signature?: string;
  args?: (string | string[])[];
}

/** One little-endian method-call message. */
export function buildCall(serial: number, c: CallSpec): Buffer {
  const sig = c.signature ?? "";
  const args = c.args ?? [];
  const types = sig.match(/as|[so]/g) ?? [];
  if (types.join("") !== sig || types.length !== args.length) throw new DBusError("PROTOCOL", "only string arguments are supported");
  const body = new Writer();
  types.forEach((t, i) => (t === "as" ? body.strArray(args[i] as string[]) : body.str(args[i] as string)));
  const f = new Writer();
  const field = (code: number, vsig: string, write: (w: Writer) => void) => {
    f.align(8);
    f.u8(code);
    f.sig(vsig);
    write(f);
  };
  field(1, "o", (w) => w.str(c.path));
  field(3, "s", (w) => w.str(c.member));
  field(2, "s", (w) => w.str(c.iface));
  if (c.destination) field(6, "s", (w) => w.str(c.destination!));
  if (sig) field(8, "g", (w) => w.sig(sig));
  const head = Buffer.alloc(16);
  head[0] = 0x6c; // 'l': little endian
  head[1] = 1; // method call
  head[2] = 0; // flags
  head[3] = 1; // protocol version
  head.writeUInt32LE(body.length, 4);
  head.writeUInt32LE(serial, 8);
  head.writeUInt32LE(f.length, 12);
  const pad = (8 - ((16 + f.length) % 8)) % 8;
  return Buffer.concat([head, Buffer.from(f.bytes), Buffer.alloc(pad), Buffer.from(body.bytes)]);
}

/** Writes values of any supported type (used for replies in tests and by a fake systemd). Variants are `{ variant, sig }`. */
function writeType(w: Writer, t: string, v: DBusValue): void {
  switch (t[0]) {
    case "y": w.u8(Number(v)); return;
    case "b": w.u32(v ? 1 : 0); return;
    case "u": case "i": case "h": w.u32(Number(v)); return;
    case "t": case "x": {
      w.align(8);
      const b = Buffer.alloc(8);
      b.writeBigUInt64LE(BigInt.asUintN(64, BigInt(v as number | bigint)));
      for (const x of b) w.bytes.push(x);
      return;
    }
    case "s": case "o": w.str(String(v)); return;
    case "g": w.sig(String(v)); return;
    case "v": {
      const x = v as { variant: DBusValue; sig: string };
      w.sig(x.sig);
      writeType(w, x.sig, x.variant);
      return;
    }
    case "a": {
      const elem = t.slice(1);
      const items = elem[0] === "{" ? Object.entries(v as { [key: string]: DBusValue }) : (v as DBusValue[]);
      w.align(4);
      const lenAt = w.length;
      w.u32(0);
      const align = elem[0] === "(" || elem[0] === "{" || elem[0] === "x" || elem[0] === "t" || elem[0] === "d" ? 8 : elem[0] === "y" || elem[0] === "g" ? 1 : elem[0] === "n" || elem[0] === "q" ? 2 : 4;
      w.align(align);
      const start = w.length;
      for (const it of items) {
        if (elem[0] === "{") {
          w.align(8);
          const kt = elem.slice(1, 1 + typeLen(elem, 1));
          const vt = elem.slice(1 + kt.length, elem.length - 1);
          writeType(w, kt, (it as [string, DBusValue])[0]);
          writeType(w, vt, (it as [string, DBusValue])[1]);
        } else writeType(w, elem, it as DBusValue);
      }
      const n = w.length - start;
      w.bytes[lenAt] = n & 0xff; w.bytes[lenAt + 1] = (n >>> 8) & 0xff; w.bytes[lenAt + 2] = (n >>> 16) & 0xff; w.bytes[lenAt + 3] = (n >>> 24) & 0xff;
      return;
    }
    case "(": {
      w.align(8);
      let i = 1;
      let k = 0;
      while (t[i] !== ")") {
        const n = typeLen(t, i);
        writeType(w, t.slice(i, i + n), (v as DBusValue[])[k++]!);
        i += n;
      }
      return;
    }
    default:
      throw new DBusError("PROTOCOL", `unsupported type ${t}`);
  }
}

/** A little-endian message of any type (2 = method return, 3 = error, 4 = signal), for tests and fakes. */
export function buildMessage(type: number, serial: number, fields: { replySerial?: number; errorName?: string }, signature: string, values: DBusValue[]): Buffer {
  const body = new Writer();
  for (let i = 0, k = 0; i < signature.length; k++) {
    const n = typeLen(signature, i);
    writeType(body, signature.slice(i, i + n), values[k]!);
    i += n;
  }
  const f = new Writer();
  const field = (code: number, vsig: string, write: (w: Writer) => void) => { f.align(8); f.u8(code); f.sig(vsig); write(f); };
  if (fields.errorName) field(4, "s", (w) => w.str(fields.errorName!));
  if (fields.replySerial !== undefined) field(5, "u", (w) => w.u32(fields.replySerial!));
  if (signature) field(8, "g", (w) => w.sig(signature));
  const head = Buffer.alloc(16);
  head[0] = 0x6c; head[1] = type; head[3] = 1;
  head.writeUInt32LE(body.length, 4);
  head.writeUInt32LE(serial, 8);
  head.writeUInt32LE(f.length, 12);
  const pad = (8 - ((16 + f.length) % 8)) % 8;
  return Buffer.concat([head, Buffer.from(f.bytes), Buffer.alloc(pad), Buffer.from(body.bytes)]);
}

/* ---------- messages and the connection ---------- */

export interface Message {
  type: number;
  serial: number;
  replySerial?: number;
  errorName?: string;
  /** of a method call */
  path?: string;
  iface?: string;
  member?: string;
  signature: string;
  body: DBusValue[];
}

/** Takes one complete message off the front of `buf`, or null if it is not complete yet. */
export function takeMessage(buf: Buffer): { msg: Message; rest: Buffer } | null {
  if (buf.length < 16) return null;
  const le = buf[0] === 0x6c;
  if (!le && buf[0] !== 0x42) throw new DBusError("PROTOCOL", "bad endianness byte");
  const bodyLen = le ? buf.readUInt32LE(4) : buf.readUInt32BE(4);
  const serial = le ? buf.readUInt32LE(8) : buf.readUInt32BE(8);
  const fieldsLen = le ? buf.readUInt32LE(12) : buf.readUInt32BE(12);
  if (fieldsLen > 1 << 20 || bodyLen > 16 << 20) throw new DBusError("PROTOCOL", "message too large");
  const headerEnd = Math.ceil((16 + fieldsLen) / 8) * 8;
  const total = headerEnd + bodyLen;
  if (buf.length < total) return null;
  const r = new Reader(buf.subarray(0, 16 + fieldsLen), le);
  r.off = 16;
  let replySerial: number | undefined;
  let errorName: string | undefined;
  let path: string | undefined, iface: string | undefined, member: string | undefined;
  let signature = "";
  while (r.off < 16 + fieldsLen) {
    r.align(8);
    const code = r.u8();
    const vsig = r.sig();
    const v = readType(r, vsig);
    if (code === 5 && typeof v === "number") replySerial = v;
    else if (code === 4 && typeof v === "string") errorName = v;
    else if (code === 8 && typeof v === "string") signature = v;
    else if (code === 1 && typeof v === "string") path = v;
    else if (code === 2 && typeof v === "string") iface = v;
    else if (code === 3 && typeof v === "string") member = v;
  }
  const body = signature ? readBody(buf.subarray(headerEnd, total), signature, le) : [];
  return { msg: { type: buf[1]!, serial, replySerial, errorName, path, iface, member, signature, body }, rest: buf.subarray(total) };
}

export interface ConnectOptions {
  /** path of the unix socket */
  socketPath: string;
  /** user id for the EXTERNAL authentication (the socket's owner) */
  uid?: number;
  /** a bus daemon (not systemd's private socket) wants a Hello call first */
  hello?: boolean;
  timeoutMs?: number;
}

/** One connection, one call at a time. */
export class DBusConnection {
  private buf: Buffer = Buffer.alloc(0);
  private serial = 0;
  private waiter: ((m: Message) => void) | null = null;
  private failure: ((e: DBusError) => void) | null = null;
  private closed = false;
  private rx = 0;
  private stats = new Map<string, number>();

  private constructor(private readonly sock: Socket, private readonly timeoutMs: number) {}

  static async open(o: ConnectOptions): Promise<DBusConnection> {
    const timeoutMs = o.timeoutMs ?? 30_000;
    const sock = connect(o.socketPath);
    const c = new DBusConnection(sock, timeoutMs);
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new DBusError("TIMEOUT", "connecting to systemd timed out")), timeoutMs);
      sock.once("connect", () => { clearTimeout(t); resolve(); });
      sock.once("error", (e: NodeJS.ErrnoException) => { clearTimeout(t); reject(new DBusError("CONNECT", `cannot connect to ${o.socketPath} (${e.code ?? "error"})`)); });
    });
    sock.on("error", (e: NodeJS.ErrnoException) => c.fail(new DBusError("CONNECT", `connection error (${e.code ?? "error"})`)));
    sock.on("close", () => c.fail(new DBusError("CONNECT", "connection closed")));
    try {
      await c.authenticate(o.uid ?? process.getuid?.() ?? 0);
      sock.on("data", (d: Buffer) => c.onData(d));
      if (c.buf.length > 0) c.drain();
      if (o.hello) await c.call({ destination: "org.freedesktop.DBus", path: "/org/freedesktop/DBus", iface: "org.freedesktop.DBus", member: "Hello" });
    } catch (e) {
      c.close(); // never leave the socket open when the connection could not be set up
      throw e;
    }
    return c;
  }

  private fail(e: DBusError): void {
    if (this.closed) return;
    this.closed = true;
    this.failure?.(e);
    this.failure = null;
    this.sock.destroy();
  }

  /** Same handshake as systemctl/sd-bus: everything in one write, then wait for OK (and the answer to NEGOTIATE_UNIX_FD). */
  private authenticate(_uid: number): Promise<void> {
    return new Promise((resolve, reject) => {
      let text = "";
      let ok = false;
      const t = setTimeout(() => done(new DBusError("TIMEOUT", `systemd did not answer the authentication${text ? ` (${JSON.stringify(text.slice(0, 60))})` : ""}`)), this.timeoutMs);
      const done = (e?: DBusError) => {
        clearTimeout(t);
        this.sock.off("data", onData);
        if (e) reject(e);
        else resolve();
      };
      const onData = (d: Buffer) => {
        text += d.toString("latin1");
        for (;;) {
          const nl = text.indexOf("\r\n");
          if (nl < 0) return;
          const line = text.slice(0, nl);
          text = text.slice(nl + 2);
          if (line.startsWith("DATA")) continue;
          if (line.startsWith("OK")) { ok = true; continue; }
          if (ok && (line.startsWith("AGREE_UNIX_FD") || line.startsWith("ERROR"))) {
            // whatever follows belongs to the message stream
            this.buf = Buffer.from(text, "latin1");
            return done();
          }
          return done(new DBusError("AUTH", `systemd refused the connection (${line.slice(0, 40)})`));
        }
      };
      this.sock.on("data", onData);
      this.sock.write(Buffer.concat([Buffer.from([0]), Buffer.from("AUTH EXTERNAL\r\nDATA\r\nNEGOTIATE_UNIX_FD\r\nBEGIN\r\n", "ascii")]));
    });
  }

  private onData(d: Buffer): void {
    this.rx += d.length;
    this.buf = Buffer.concat([this.buf, d]);
    this.drain();
  }

  private drain(): void {
    try {
      for (;;) {
        const m = takeMessage(this.buf);
        if (!m) return;
        this.buf = Buffer.from(m.rest);
        const k = m.msg.type === 4 ? `signal ${m.msg.member ?? "?"}` : `type ${m.msg.type} reply ${m.msg.replySerial ?? "-"} ${m.msg.errorName ?? ""}`.trim();
        this.stats.set(k, (this.stats.get(k) ?? 0) + 1);
        if (this.waiter) this.waiter(m.msg);
      }
    } catch (e) {
      this.fail(e instanceof DBusError ? e : new DBusError("PROTOCOL", "unreadable message"));
    }
  }

  /** Calls a method and returns the reply values; a D-Bus error reply throws a REMOTE error. */
  call(c: CallSpec): Promise<DBusValue[]> {
    if (this.closed) return Promise.reject(new DBusError("CONNECT", "connection closed"));
    const serial = ++this.serial;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.waiter = null; this.failure = null; reject(new DBusError("TIMEOUT", `systemd did not answer ${c.member} (${this.rx} bytes received${this.pendingInfo()})`)); }, this.timeoutMs);
      this.failure = (e) => { clearTimeout(t); reject(e); };
      this.waiter = (m) => {
        if (m.replySerial !== serial || (m.type !== 2 && m.type !== 3)) return; // signals and other replies
        clearTimeout(t);
        this.waiter = null;
        this.failure = null;
        if (m.type === 3) {
          const text = typeof m.body[0] === "string" ? m.body[0] : "";
          reject(new DBusError("REMOTE", `${m.errorName ?? "error"}${text ? `: ${text.slice(0, 200)}` : ""}`, m.errorName));
        } else resolve(m.body);
      };
      this.sock.write(buildCall(serial, c));
    });
  }

  /** for timeout diagnostics: what the buffered, not yet complete message looks like */
  private pendingInfo(): string {
    const b = this.buf;
    const seen = this.stats.size ? `, seen: ${[...this.stats].slice(0, 12).map(([k, n]) => `${k} x${n}`).join("; ")}, call serial ${this.serial}` : "";
    if (b.length < 16) return `${seen}${b.length ? `, ${b.length} bytes buffered: ${b.toString("hex")}` : ""}`;
    const le = b[0] === 0x6c;
    const body = le ? b.readUInt32LE(4) : b.readUInt32BE(4);
    const fields = le ? b.readUInt32LE(12) : b.readUInt32BE(12);
    return `, buffered ${b.length} of ${Math.ceil((16 + fields) / 8) * 8 + body}, type ${b[1]}, head ${b.subarray(0, 16).toString("hex")}${seen}`;
  }

  close(): void {
    this.closed = true;
    this.sock.destroy();
  }
}
