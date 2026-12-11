import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { DBusConnection, DBusError, buildCall, buildMessage, readBody, takeMessage } from "../src/systemd/dbus.js";

describe("D-Bus wire format", () => {
  it("reads an array of structs from the bytes the specification prescribes (a(ss) with two entries)", () => {
    // length (4) | pad to 8 | struct 1: "ab" (len 2, 'a','b',NUL) pad to 4, "cd" | pad to 8 | struct 2: "e" pad "fg"
    const b = Buffer.concat([
      Buffer.from([0x24, 0, 0, 0]), Buffer.alloc(4), // array length 36, padding to the struct alignment
      Buffer.from([2, 0, 0, 0, 0x61, 0x62, 0, 0, 2, 0, 0, 0, 0x63, 0x64, 0, 0]), // "ab" + 1 pad byte, "cd" + 1 pad byte -> 16 bytes
      Buffer.alloc(0),
      Buffer.from([1, 0, 0, 0, 0x65, 0, 0, 0, 2, 0, 0, 0, 0x66, 0x67, 0]), // second struct starts at an offset divisible by 8: 8 + 16 = 24 -> yes
    ]);
    // 16 bytes first struct + 15 bytes second struct (no trailing pad needed) = 31; adjust the declared length
    b.writeUInt32LE(31, 0);
    assert.deepEqual(readBody(b, "a(ss)"), [[["ab", "cd"], ["e", "fg"]]]);
  });

  it("round-trips strings, arrays, structs, dictionaries and variants", () => {
    const sig = "sa(usssoo)a{sv}as";
    const vals = [
      "x",
      [[7, "u.service", "start", "running", "/j/1", "/u/1"], [8, "v.service", "stop", "waiting", "/j/2", "/u/2"]],
      { ActiveState: { variant: "active", sig: "s" }, Pid: { variant: 1234, sig: "u" }, Names: { variant: ["a", "b"], sig: "as" } },
      ["one", "two", "three"],
    ];
    const msg = buildMessage(2, 5, { replySerial: 3 }, sig, vals as never);
    const t = takeMessage(msg)!;
    assert.equal(t.msg.replySerial, 3);
    assert.equal(t.msg.signature, sig);
    assert.deepEqual(t.msg.body, vals);
    assert.equal(t.rest.length, 0);
  });

  it("frames messages: partial data waits, two messages come out one after the other", () => {
    const a = buildMessage(2, 1, { replySerial: 1 }, "s", ["first"]);
    const b = buildMessage(2, 2, { replySerial: 2 }, "s", ["second"]);
    const all = Buffer.concat([a, b]);
    assert.equal(takeMessage(all.subarray(0, a.length - 1)), null);
    const one = takeMessage(all)!;
    assert.deepEqual(one.msg.body, ["first"]);
    assert.deepEqual(takeMessage(Buffer.from(one.rest))!.msg.body, ["second"]);
  });

  it("builds a method call that reads back with its fields", () => {
    const c = buildCall(9, { destination: "org.freedesktop.systemd1", path: "/org/freedesktop/systemd1", iface: "org.freedesktop.systemd1.Manager", member: "StartUnit", signature: "ss", args: ["a.service", "replace"] });
    const m = takeMessage(c)!.msg;
    assert.deepEqual([m.type, m.serial, m.path, m.iface, m.member, m.signature, m.body], [1, 9, "/org/freedesktop/systemd1", "org.freedesktop.systemd1.Manager", "StartUnit", "ss", ["a.service", "replace"]]);
    assert.throws(() => buildCall(1, { path: "/", iface: "i", member: "m", signature: "u", args: ["1"] }), DBusError);
  });

  it("refuses garbage: a bad endianness byte, an oversized message, a cut-off body", () => {
    assert.throws(() => takeMessage(Buffer.alloc(16, 0x41)), DBusError);
    const big = Buffer.alloc(16);
    big[0] = 0x6c; big[3] = 1; big.writeUInt32LE(0x7fffffff, 4);
    assert.throws(() => takeMessage(big), DBusError);
    assert.throws(() => readBody(Buffer.from([9, 0, 0, 0, 1]), "s"), DBusError);
  });
});

describe("D-Bus connection", () => {
  const withServer = async (handler: (sock: import("node:net").Socket) => void, f: (path: string) => Promise<void>) => {
    const dir = mkdtempSync(join(tmpdir(), "dbus-test-"));
    const path = join(dir, "s");
    const sockets: import("node:net").Socket[] = []; const server = createServer((s) => { sockets.push(s); handler(s); });
    await new Promise<void>((r) => server.listen(path, r));
    try { await f(path); } finally { for (const s of sockets) s.destroy(); await new Promise<void>((r) => server.close(() => r())); rmSync(dir, { recursive: true, force: true }); }
  };

  it("authenticates like sd-bus (AUTH EXTERNAL, DATA, BEGIN) and answers a call", async () => {
    let auth = "";
    await withServer((sock) => {
      let buf = Buffer.alloc(0);
      let phase = 0;
      sock.on("data", (d) => {
        buf = Buffer.concat([buf, d]);
        if (phase === 0 && buf.includes("AUTH EXTERNAL\r\n")) { auth = buf.toString("latin1").replace(/^\0/, "").split("\r\n")[0]!; buf = Buffer.alloc(0); sock.write("DATA\r\n"); phase = 0.5; }
        else if (phase === 0.5 && buf.includes("DATA\r\n")) { buf = Buffer.alloc(0); sock.write("OK 00112233445566778899aabbccddeeff\r\n"); phase = 1; }
        else if (phase === 1 && buf.includes("BEGIN\r\n")) { buf = buf.subarray(buf.indexOf("BEGIN\r\n") + 7); phase = 2; }
        if (phase === 2) {
          const t = takeMessage(buf);
          if (!t) return;
          buf = Buffer.from(t.rest);
          // a signal first (must be ignored), then the reply
          sock.write(buildMessage(4, 50, {}, "s", ["noise"]));
          sock.write(buildMessage(2, 51, { replySerial: t.msg.serial }, "s", [`hello ${String(t.msg.body[0])}`]));
        }
      });
    }, async (path) => {
      const c = await DBusConnection.open({ socketPath: path, uid: 1002, timeoutMs: 2000 });
      const r = await c.call({ path: "/x", iface: "i.f", member: "M", signature: "s", args: ["world"] });
      assert.deepEqual(r, ["hello world"]);
      c.close();
    });
    assert.equal(auth, "AUTH EXTERNAL");
  });

  it("turns an error reply into a REMOTE error with the name", async () => {
    await withServer((sock) => {
      let buf = Buffer.alloc(0), phase = 0;
      sock.on("data", (d) => {
        buf = Buffer.concat([buf, d]);
        if (phase === 0 && buf.includes("AUTH EXTERNAL\r\n")) { buf = Buffer.alloc(0); sock.write("DATA\r\n"); phase = 0.5; }
        else if (phase === 0.5 && buf.includes("DATA\r\n")) { buf = Buffer.alloc(0); sock.write("OK 00\r\n"); phase = 1; }
        else if (phase === 1 && buf.includes("BEGIN\r\n")) { buf = buf.subarray(buf.indexOf("BEGIN\r\n") + 7); phase = 2; }
        if (phase === 2) { const t = takeMessage(buf); if (t) { buf = Buffer.from(t.rest); sock.write(buildMessage(3, 9, { replySerial: t.msg.serial, errorName: "org.freedesktop.systemd1.NoSuchUnit" }, "s", ["Unit x.service not found."])); } }
      });
    }, async (path) => {
      const c = await DBusConnection.open({ socketPath: path, timeoutMs: 2000 });
      await assert.rejects(c.call({ path: "/x", iface: "i", member: "M" }), (e: DBusError) => e.code === "REMOTE" && e.remote === "org.freedesktop.systemd1.NoSuchUnit" && /not found/.test(e.message));
      c.close();
    });
  });

  it("reports a refused authentication, a missing socket and a silent peer", async () => {
    await withServer((sock) => { sock.once("data", () => sock.write("REJECTED EXTERNAL\r\n")); }, async (path) => {
      await assert.rejects(DBusConnection.open({ socketPath: path, timeoutMs: 1000 }), (e: DBusError) => e.code === "AUTH");
    });
    await assert.rejects(DBusConnection.open({ socketPath: "/nonexistent/private", timeoutMs: 500 }), (e: DBusError) => e.code === "CONNECT");
    await withServer(() => undefined, async (path) => {
      await assert.rejects(DBusConnection.open({ socketPath: path, timeoutMs: 300 }), (e: DBusError) => e.code === "TIMEOUT");
    });
  });
});

// against a real dbus-daemon (an independent implementation of the protocol), where one is installed
const hasDaemon = spawnSync("dbus-daemon", ["--version"]).status === 0;
describe("D-Bus against a real dbus-daemon", { skip: !hasDaemon }, () => {
  it("authenticates, says Hello and reads strings, arrays, dictionaries, variants and errors", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dbus-real-"));
    const sock = join(dir, "bus");
    const d = spawn("dbus-daemon", ["--session", "--nofork", `--address=unix:path=${sock}`], { stdio: "ignore" });
    try {
      for (let i = 0; i < 50; i++) { try { const c = await DBusConnection.open({ socketPath: sock, hello: true, timeoutMs: 2000 }); c.close(); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
      const c = await DBusConnection.open({ socketPath: sock, hello: true, timeoutMs: 3000 });
      const bus = { destination: "org.freedesktop.DBus", path: "/org/freedesktop/DBus", iface: "org.freedesktop.DBus" };
      const names = (await c.call({ ...bus, member: "ListNames" }))[0] as string[];
      assert.ok(names.includes("org.freedesktop.DBus"));
      assert.deepEqual(await c.call({ ...bus, member: "GetNameOwner", signature: "s", args: ["org.freedesktop.DBus"] }), ["org.freedesktop.DBus"]);
      const all = (await c.call({ ...bus, iface: "org.freedesktop.DBus.Properties", member: "GetAll", signature: "s", args: ["org.freedesktop.DBus"] }))[0] as Record<string, { sig: string }>;
      assert.equal(all.Features!.sig, "as");
      const cred = (await c.call({ ...bus, member: "GetConnectionCredentials", signature: "s", args: ["org.freedesktop.DBus"] }))[0] as Record<string, { variant: number }>;
      assert.equal(typeof cred.UnixUserID!.variant, "number");
      await assert.rejects(c.call({ ...bus, member: "NoSuchMethod" }), (e: DBusError) => e.code === "REMOTE" && /UnknownMethod/.test(e.remote ?? ""));
      c.close();
    } finally { d.kill(); rmSync(dir, { recursive: true, force: true }); }
  });
});
