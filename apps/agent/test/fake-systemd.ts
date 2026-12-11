import { createServer, type Server } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildMessage, takeMessage, type DBusValue } from "../src/systemd/dbus.js";

/** A stand-in for the user manager of systemd: the private socket with the few calls the agent makes. */
export interface FakeUnit {
  /** e.g. cockpit.service */
  name: string;
  /** file the unit was generated from */
  source: string;
  state: string;
  description?: string;
  /** after a start the unit stays in this state (simulates a container that does not come up) */
  startResult?: string;
  /** state a stop leads to */
  stopResult?: string;
}

export interface FakeSystemd {
  socketPath: string;
  units: Map<string, FakeUnit>;
  /** every method call received, e.g. "StartUnit cockpit.service" */
  calls: string[];
  /** ListJobs answers "busy" this many times after a start, stop or restart */
  jobPolls: number;
  uids: string[];
  close(): Promise<void>;
}

const objPath = (name: string) => `/org/freedesktop/systemd1/unit/${name.replace(/[^A-Za-z0-9]/g, (c) => `_${c.charCodeAt(0).toString(16)}`)}`;

export async function startFakeSystemd(units: FakeUnit[]): Promise<FakeSystemd> {
  const dir = mkdtempSync(join(tmpdir(), "fake-systemd-"));
  const socketPath = join(dir, "private");
  const state: FakeSystemd = { socketPath, units: new Map(units.map((u) => [u.name, { ...u }])), calls: [], jobPolls: 2, uids: [], close: async () => undefined };
  const ghosts = new Map<string, string>();
  const byObj = () => new Map([...state.units.values()].map((u) => [objPath(u.name), u]));
  let busy: { unit: string; left: number } | null = null;
  const sockets: import("node:net").Socket[] = [];
  const server: Server = createServer((sock) => {
    sockets.push(sock);
    let phase: "auth" | "begin" | "msg" = "auth";
    let buf = Buffer.alloc(0);
    let serial = 100;
    const reply = (req: { serial: number }, sig: string, values: DBusValue[]) => sock.write(buildMessage(2, ++serial, { replySerial: req.serial }, sig, values));
    const error = (req: { serial: number }, name: string, text: string) => sock.write(buildMessage(3, ++serial, { replySerial: req.serial, errorName: name }, "s", [text]));
    sock.on("data", (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (phase === "auth") {
          const i = buf.indexOf("\r\n");
          if (i < 0) return;
          const line = buf.subarray(0, i).toString("latin1").replace(/^\0/, "");
          buf = buf.subarray(i + 2);
          if (line === "AUTH EXTERNAL") { sock.write("DATA\r\n"); continue; }
          if (line !== "DATA") { sock.write("REJECTED EXTERNAL\r\n"); return; }
          state.uids.push("peer");
          sock.write("OK 0123456789abcdef0123456789abcdef\r\n");
          phase = "begin";
        } else if (phase === "begin") {
          const i = buf.indexOf("BEGIN\r\n");
          if (i < 0) return;
          buf = buf.subarray(i + 7);
          phase = "msg";
        } else {
          const t = takeMessage(buf);
          if (!t) return;
          buf = Buffer.from(t.rest);
          const msg = t.msg;
          if (msg.type !== 1) continue;
          const arg0 = typeof msg.body[0] === "string" ? msg.body[0] : "";
          state.calls.push(msg.member === "GetAll" ? `GetAll ${arg0}` : msg.member === "ListJobs" || msg.member === "ListUnitFilesByPatterns" ? String(msg.member) : `${msg.member} ${arg0}`);
          if (msg.member === "ListUnitFilesByPatterns") {
            if (JSON.stringify(msg.body) !== JSON.stringify([["generated"], ["*.service"]])) { error(msg, "org.freedesktop.DBus.Error.InvalidArgs", "bad arguments"); continue; }
            reply(msg, "a(ss)", [[...state.units.values()].map((u) => [`/run/user/1002/systemd/generator/${u.name}`, "generated"] as DBusValue)]);
          } else if (msg.member === "LoadUnit") {
            // like systemd: an unknown name still gives a (not-found) unit object
            if (!state.units.has(arg0)) ghosts.set(objPath(arg0), arg0);
            reply(msg, "o", [objPath(arg0)]);
          } else if (msg.member === "GetAll" && msg.iface === "org.freedesktop.DBus.Properties") {
            const ghost = ghosts.get(msg.path ?? "");
            const u = byObj().get(msg.path ?? "") ?? (ghost ? { name: ghost, source: "", state: "inactive" } : undefined);
            if (!u) error(msg, "org.freedesktop.DBus.Error.UnknownObject", "no such object");
            else reply(msg, "a{sv}", [{
              ActiveState: { variant: u.state, sig: "s" }, SubState: { variant: u.state === "active" ? "running" : "dead", sig: "s" },
              SourcePath: { variant: u.source, sig: "s" }, Description: { variant: u.description ?? u.name, sig: "s" }, LoadState: { variant: "loaded", sig: "s" }, Id: { variant: u.name, sig: "s" },
            }]);
          } else if (msg.member === "StartUnit" || msg.member === "StopUnit" || msg.member === "RestartUnit") {
            const u = state.units.get(arg0);
            if (!u) error(msg, "org.freedesktop.systemd1.NoSuchUnit", `Unit ${arg0} not found.`);
            else {
              u.state = msg.member === "StopUnit" ? (u.stopResult ?? "inactive") : (u.startResult ?? "active");
              busy = { unit: arg0, left: state.jobPolls };
              reply(msg, "o", ["/org/freedesktop/systemd1/job/1"]);
            }
          } else if (msg.member === "ListJobs") {
            if (busy && busy.left > 0) { busy.left -= 1; reply(msg, "a(usssoo)", [[[1, busy.unit, "start", "running", "/org/freedesktop/systemd1/job/1", objPath(busy.unit)] as DBusValue]]); }
            else reply(msg, "a(usssoo)", [[]]);
          } else error(msg, "org.freedesktop.DBus.Error.UnknownMethod", `unknown ${msg.member}`);
        }
      }
    });
  });
  await new Promise<void>((r) => server.listen(socketPath, r));
  state.close = async () => {
    for (const x of sockets) x.destroy();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  };
  return state;
}
