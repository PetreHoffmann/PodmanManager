import { basename } from "node:path";
import { PodmanError } from "../podman/client.js";
import { DBusConnection, DBusError, type DBusValue } from "./dbus.js";

/**
 * Control of Quadlet containers through systemd (the user manager's private D-Bus socket). Quadlet starts containers
 * with `--rm`, so a stopped one is gone from Podman; only its unit remains. Start, stop and restart therefore go to the
 * unit. Only units that were generated from a `.container` file are touched, never the agent's own unit.
 */
export interface SystemdSettings {
  enabled: boolean;
  /** the user manager's private socket as seen inside the agent container */
  socket: string;
}

export const DEFAULT_SYSTEMD_SOCKET = "/run/systemd-user/private";

export function loadSystemdSettings(env: Record<string, string | undefined> = process.env): SystemdSettings {
  const enabled = /^(1|true|yes|on)$/i.test((env.SYSTEMD_CONTROL ?? "").trim());
  const socket = (env.SYSTEMD_SOCKET ?? "").trim() || DEFAULT_SYSTEMD_SOCKET;
  return { enabled, socket };
}

export type QuadletAction = "start" | "stop" | "restart";
export const UNIT_RE = /^[A-Za-z0-9_.@:-]{1,120}\.service$/;

export interface QuadletUnit {
  /** e.g. cockpit.service */
  unit: string;
  /** the unit without ".service" */
  name: string;
  /** active, inactive, failed, activating, deactivating */
  activeState: string;
  subState: string;
  description: string;
}

export interface QuadletResult {
  unit: string;
  activeState: string;
  changed: boolean;
  /** systemd was still working when the agent stopped waiting */
  pending?: boolean;
}

const MANAGER = { destination: "org.freedesktop.systemd1", path: "/org/freedesktop/systemd1", iface: "org.freedesktop.systemd1.Manager" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const variantString = (v: DBusValue | undefined): string => (typeof v === "object" && v !== null && !Array.isArray(v) && "variant" in v && typeof v.variant === "string" ? v.variant : "");

export interface SystemdControlOptions {
  socketPath: string;
  /** units that must not be controlled (the agent's own, the update peer's) */
  excluded: () => Promise<string[]>;
  uid?: number;
  /** per D-Bus call */
  timeoutMs?: number;
  /** how long to wait for systemd to finish a start, stop or restart */
  waitMs?: number;
  pollMs?: number;
  log?: { info(m: string): void; error(m: string): void };
}

export class SystemdControl {
  constructor(private readonly o: SystemdControlOptions) {}

  /** `retries`: only for read-only work; a call systemd never answers is tried again on a fresh connection (with a shorter timeout). */
  private async withConn<T>(f: (c: DBusConnection) => Promise<T>, retries = 0): Promise<T> {
    let c: DBusConnection | undefined;
    try {
      const timeoutMs = this.o.timeoutMs ?? (retries > 0 ? 8_000 : 30_000);
      for (let attempt = 0; ; attempt++) {
        try {
          c = await DBusConnection.open({ socketPath: this.o.socketPath, uid: this.o.uid, timeoutMs });
          return await f(c);
        } catch (e) {
          if (attempt >= retries || !(e instanceof DBusError) || e.code !== "TIMEOUT") throw e;
          this.o.log?.error(`systemd did not answer (${e.message}), trying again`);
          c?.close();
          c = undefined;
        }
      }
    } catch (e) {
      if (e instanceof DBusError) {
        if (e.code === "TIMEOUT") throw new PodmanError("PODMAN_TIMEOUT", `systemd did not answer in time (${e.message})`);
        if (e.code === "REMOTE") throw new PodmanError("PODMAN_API_ERROR", `systemd: ${e.message}`.slice(0, 300), 502);
        throw new PodmanError("SYSTEMD_UNAVAILABLE", `Cannot talk to systemd: ${e.message}`.slice(0, 300), 503);
      }
      throw e;
    } finally {
      c?.close();
    }
  }

  private async unitProps(c: DBusConnection, unit: string): Promise<{ objectPath: string; props: Record<string, string> }> {
    const [obj] = await c.call({ ...MANAGER, member: "LoadUnit", signature: "s", args: [unit] });
    const objectPath = String(obj);
    const [all] = await c.call({ destination: MANAGER.destination, path: objectPath, iface: "org.freedesktop.DBus.Properties", member: "GetAll", signature: "s", args: ["org.freedesktop.systemd1.Unit"] });
    const d = (all ?? {}) as { [key: string]: DBusValue };
    return { objectPath, props: { ActiveState: variantString(d.ActiveState), SubState: variantString(d.SubState), SourcePath: variantString(d.SourcePath), Description: variantString(d.Description) } };
  }

  /** Every unit generated from a `.container` file (including the excluded ones, which are flagged). */
  private async listAll(c: DBusConnection): Promise<(QuadletUnit & { objectPath: string })[]> {
    // only the generated units: the full ListUnitFiles reply is large and real systemd did not answer it in time
    let files: unknown;
    try {
      [files] = await c.call({ ...MANAGER, member: "ListUnitFilesByPatterns", signature: "asas", args: [["generated"], ["*.service"]] });
    } catch (e) {
      if (!(e instanceof DBusError) || e.code !== "REMOTE" || !/UnknownMethod/.test(e.remote ?? "")) throw e;
      [files] = await c.call({ ...MANAGER, member: "ListUnitFiles" });
    }
    const out: (QuadletUnit & { objectPath: string })[] = [];
    for (const f of Array.isArray(files) ? files : []) {
      const [path, state] = Array.isArray(f) ? f : [];
      if (typeof path !== "string" || state !== "generated" || !path.includes("/systemd/generator")) continue;
      const unit = basename(path);
      if (!UNIT_RE.test(unit)) continue;
      const { objectPath, props } = await this.unitProps(c, unit);
      if (!props.SourcePath!.endsWith(".container")) continue; // .network, .volume, .pod, ... are not containers
      out.push({ unit, name: unit.slice(0, -".service".length), activeState: props.ActiveState || "unknown", subState: props.SubState ?? "", description: props.Description ?? "", objectPath });
    }
    return out.sort((a, b) => a.unit.localeCompare(b.unit));
  }

  private async excludedSet(): Promise<Set<string>> {
    try {
      return new Set((await this.o.excluded()).filter((u) => !!u));
    } catch {
      return new Set();
    }
  }

  /** The Quadlet container units that may be controlled. */
  async list(): Promise<QuadletUnit[]> {
    const ex = await this.excludedSet();
    return this.withConn(async (c) => (await this.listAll(c)).filter((u) => !ex.has(u.unit)).map(({ objectPath: _p, ...u }) => u), 2);
  }

  /** Whether the unit is a controllable Quadlet container unit (made from a `.container` file, not excluded). One connection, two calls. */
  async manages(unit: string): Promise<boolean> {
    if (!UNIT_RE.test(unit)) return false;
    if ((await this.excludedSet()).has(unit)) return false;
    return this.withConn(async (c) => (await this.unitProps(c, unit)).props.SourcePath!.endsWith(".container"), 2);
  }

  async act(unit: string, action: QuadletAction): Promise<QuadletResult> {
    if (!UNIT_RE.test(unit)) throw new PodmanError("INVALID_PARAM", "Invalid unit name");
    if ((await this.excludedSet()).has(unit)) throw new PodmanError("UNIT_PROTECTED", "This unit runs the agent itself (or the master it updates) and is not controlled here", 409);
    const t0 = Date.now();
    const took = () => `${Date.now() - t0} ms`;
    const { props } = await this.withConn((c) => this.unitProps(c, unit), 2);
    return this.withConn(async (c) => {
      if (!props.SourcePath!.endsWith(".container")) throw new PodmanError("UNIT_NOT_FOUND", "No Quadlet container unit with this name", 404);
      const was = props.ActiveState || "unknown";
      const running = was === "active" || was === "activating" || was === "reloading";
      if (action === "start" && running) return { unit, activeState: was, changed: false };
      if (action === "stop" && !running && was !== "deactivating") return { unit, activeState: was, changed: false };
      const method = action === "start" ? "StartUnit" : action === "stop" ? "StopUnit" : "RestartUnit";
      await c.call({ ...MANAGER, member: method, signature: "ss", args: [unit, "replace"] });
      this.o.log?.info(`quadlet ${unit} ${action}: queued after ${took()} (was ${was})`);
      // wait until systemd has no job left for the unit (a start of a container can include pulling the image)
      const deadline = Date.now() + (this.o.waitMs ?? 60_000);
      let pending = false;
      for (;;) {
        const [jobs] = await c.call({ ...MANAGER, member: "ListJobs" });
        const busy = (Array.isArray(jobs) ? jobs : []).some((j) => Array.isArray(j) && j[1] === unit);
        if (!busy) break;
        if (Date.now() >= deadline) {
          pending = true;
          break;
        }
        await sleep(this.o.pollMs ?? 500);
      }
      const now = (await this.unitProps(c, unit)).props.ActiveState || "unknown";
      this.o.log?.info(`quadlet ${unit} ${action}: ${pending ? "still running" : "finished"} after ${took()}, state ${now}`);
      // systemd is still working (a slow stop or start): not an error, the caller sees the state in between
      if (pending) return { unit, activeState: now, changed: true, pending: true };
      if (action !== "stop" && now !== "active") throw new PodmanError("UNIT_FAILED", `${unit} is "${now}" after ${action} (see journalctl --user -u ${unit})`, 409);
      if (action === "stop" && now !== "inactive" && now !== "failed") throw new PodmanError("UNIT_FAILED", `${unit} is "${now}" after stop`, 409);
      return { unit, activeState: now, changed: true };
    });
  }
}
