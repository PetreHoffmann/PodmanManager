import { kubeBody, type KubePlan } from "./kube.js";
import type { ContainerAction, ContainerInfo, ContainerStatsRaw, StatsReport, ImageDeleteResult, ImageInfo, ImagePruneResult, LogLine, NetworkInfo, PodInfo, PodLogs, RemoveResult, StorageInfo, VolumeInfo } from "../../../../shared/types/index.js";
import { PodmanClient, PodmanError, TOO_LARGE_MESSAGE, type PodmanResponse } from "./client.js";
import { parseLogStream } from "./logs.js";
import type { SystemdControl } from "../systemd/quadlet.js";
import { clip, demux, EXEC_MAX_OUTPUT, type ExecRequest, type ExecResult } from "./exec.js";
import { mapContainerConfig, type ContainerConfig } from "./config.js";
import { libpodPodSpec, libpodSpec, type CreatePodRequest, type CreateRequest } from "./create.js";

export const CONTAINER_ID_RE = /^[a-f0-9]{12,64}$/;

export function isValidContainerId(id: string): boolean {
  return CONTAINER_ID_RE.test(id);
}

/** Pod ids have the same shape as container ids (hex, 12-64). */
export const isValidPodId = isValidContainerId;

function json(res: PodmanResponse): unknown {
  try {
    return JSON.parse(res.body.toString("utf8"));
  } catch {
    throw new PodmanError("PODMAN_API_ERROR", "Invalid JSON from Podman", res.status);
  }
}

function upstreamMessage(res: PodmanResponse): string {
  try {
    const o = JSON.parse(res.body.toString("utf8")) as { message?: unknown; cause?: unknown };
    const errs = (o as { Errs?: unknown }).Errs;
    const e = Array.isArray(errs) ? errs.filter((x) => typeof x === "string").join("; ") : "";
    const m = typeof o.message === "string" ? o.message : typeof o.cause === "string" ? o.cause : e;
    if (m) return m.slice(0, 300);
  } catch {
    /* fall through */
  }
  return `Podman returned HTTP ${res.status}`;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function isoTime(v: unknown): string | null {
  if (typeof v === "number") return v > 0 ? new Date(v * 1000).toISOString() : null;
  if (typeof v === "string" && v !== "") {
    if (v.startsWith("0001-")) return null;
    const t = Date.parse(v);
    return Number.isNaN(t) ? null : new Date(t).toISOString();
  }
  return null;
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (typeof v === "object" && v !== null ? (v as Rec) : {});

export function mapListItem(raw: unknown): ContainerInfo {
  const o = rec(raw);
  const names = Array.isArray(o.Names) ? o.Names : [];
  return {
    id: str(o.Id),
    name: str(names[0]).replace(/^\//, ""),
    image: str(o.Image),
    state: str(o.State),
    status: str(o.Status) || str(o.State),
    createdAt: isoTime(o.Created) ?? isoTime(o.CreatedAt),
    startedAt: isoTime(o.StartedAt),
    podId: str(o.Pod) || null,
    podName: str(o.PodName) || null,
    systemdUnit: str(rec(o.Labels).PODMAN_SYSTEMD_UNIT) || null,
    infra: o.IsInfra === true,
  };
}

export function mapPod(raw: unknown): PodInfo {
  const o = rec(raw);
  const infraId = str(o.InfraId);
  const list = Array.isArray(o.Containers) ? o.Containers : [];
  return {
    id: str(o.Id),
    name: str(o.Name),
    status: str(o.Status).toLowerCase() || "unknown",
    createdAt: isoTime(o.Created),
    systemdUnit: str(rec(o.Labels).PODMAN_SYSTEMD_UNIT) || null,
    containers: list.map((c) => {
      const r = rec(c);
      const names = Array.isArray(r.Names) ? str(r.Names[0]) : str(r.Names);
      const id = str(r.Id);
      return { id, name: names.replace(/^\//, ""), state: str(r.Status).toLowerCase() || "unknown", infra: infraId !== "" && id === infraId };
    }),
  };
}

export function mapInspect(raw: unknown): ContainerInfo {
  const o = rec(raw);
  const st = rec(o.State);
  return {
    id: str(o.Id),
    name: str(o.Name).replace(/^\//, ""),
    image: str(o.ImageName) || str(o.Image),
    state: str(st.Status),
    status: str(st.Status),
    createdAt: isoTime(o.Created),
    startedAt: isoTime(st.StartedAt),
    podId: str(o.Pod) || null,
    podName: str(o.PodName) || null,
    systemdUnit: str(rec(rec(o.Config).Labels).PODMAN_SYSTEMD_UNIT) || null,
    infra: o.IsInfra === true,
  };
}

export const MAX_POD_LOG_CONTAINERS = 50;
const STORAGE_TTL_MS = 60_000;
const STORAGE_TIMEOUT_MS = 30_000;

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/** Maps the libpod `system/df` report (verified with Podman 4.9.3 and 5.8.2; sums match `podman system df`). */
export function mapStorage(raw: unknown, now: Date = new Date()): StorageInfo {
  const o = rec(raw);
  const list = (v: unknown): Rec[] => (Array.isArray(v) ? v.map(rec) : []);
  const imgs = list(o.Images);
  const ctrs = list(o.Containers);
  const vols = list(o.Volumes);
  const unusedImgs = imgs.filter((i) => num(i.Containers) === 0);
  // ImagesSize counts shared layers once; fall back to the sum of the unique parts plus the shared base.
  const imagesSize = num(o.ImagesSize) || imgs.reduce((a, i) => a + num(i.UniqueSize), 0) + imgs.reduce((m, i) => Math.max(m, num(i.SharedSize)), 0);
  const running = ctrs.filter((c) => str(c.Status).toLowerCase() === "running");
  const containersSize = ctrs.reduce((a, c) => a + num(c.RWSize), 0);
  const volumesSize = vols.reduce((a, v) => a + num(v.Size), 0);
  return {
    images: { count: imgs.length, unused: unusedImgs.length, size: imagesSize, reclaimable: unusedImgs.reduce((a, i) => a + num(i.UniqueSize), 0) },
    containers: { count: ctrs.length, running: running.length, size: containersSize, reclaimable: ctrs.filter((c) => !running.includes(c)).reduce((a, c) => a + num(c.RWSize), 0) },
    volumes: { count: vols.length, size: volumesSize, reclaimable: vols.reduce((a, v) => a + num(v.ReclaimableSize), 0) },
    total: imagesSize + containersSize + volumesSize,
    measuredAt: now.toISOString(),
  };
}

/** Merges per-container log lines by time (stable; lines without timestamp stay behind their predecessor). */
export function mergeLogs(sources: { name: string; lines: LogLine[] }[], tail: number): LogLine[] {
  const all: { t: number; order: number; line: LogLine }[] = [];
  let order = 0;
  for (const src of sources) {
    let last = 0;
    for (const l of src.lines) {
      const t = l.ts ? Date.parse(l.ts) : NaN;
      if (!Number.isNaN(t)) last = t;
      all.push({ t: last, order: order++, line: { ...l, container: src.name } });
    }
  }
  all.sort((a, b) => a.t - b.t || a.order - b.order);
  return all.slice(-tail).map((x) => x.line);
}

export interface PodmanVersion {
  version: string | null;
  apiVersion: string | null;
}

/** Used when a Podman does not announce its libpod API version. */
export const FALLBACK_API_VERSION = "4.0.0";

export function mapImage(raw: unknown, inUse: number, isProtected: boolean): ImageInfo {
  const o = rec(raw);
  const tags = (Array.isArray(o.RepoTags) ? o.RepoTags : []).filter((t): t is string => typeof t === "string" && t !== "" && !t.startsWith("<none>"));
  return {
    id: str(o.Id).replace(/^sha256:/, ""),
    tags,
    size: num(o.Size),
    createdAt: isoTime(o.Created),
    containers: inUse,
    dangling: tags.length === 0,
    protected: isProtected,
  };
}

const RESOURCE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/;
export const isValidResourceName = (n: string) => RESOURCE_NAME_RE.test(n);

export function mapVolume(raw: unknown, unused: boolean, sizes: Map<string, number> | null): VolumeInfo {
  const o = rec(raw);
  const name = str(o.Name);
  return {
    name,
    driver: str(o.Driver) || "local",
    createdAt: isoTime(o.CreatedAt),
    size: sizes ? (sizes.get(name) ?? 0) : null,
    unused,
    anonymous: o.Anonymous === true,
  };
}

export function mapNetwork(raw: unknown, containers: string[]): NetworkInfo {
  const o = rec(raw);
  const name = str(o.name);
  const subnets = (Array.isArray(o.subnets) ? o.subnets : []).map((s) => str(rec(s).subnet)).filter(Boolean);
  return {
    name,
    id: str(o.id),
    driver: str(o.driver),
    subnets,
    internal: o.internal === true,
    dnsEnabled: o.dns_enabled === true,
    ipv6: o.ipv6_enabled === true,
    containers: [...new Set(containers)].sort(),
    protected: name === "podman",
  };
}

export function mapStats(raw: unknown, ts: number): StatsReport {
  const stats = Array.isArray(rec(raw).Stats) ? (rec(raw).Stats as unknown[]) : [];
  const containers: ContainerStatsRaw[] = [];
  for (const s of stats) {
    const o = rec(s);
    const id = str(o.ContainerID);
    if (!id) continue;
    containers.push({
      id,
      name: str(o.Name),
      cpuNano: num(o.CPUNano),
      memUsage: num(o.MemUsage),
      memLimit: num(o.MemLimit),
      netIn: num(o.NetInput),
      netOut: num(o.NetOutput),
      blockIn: num(o.BlockInput),
      blockOut: num(o.BlockOutput),
      pids: num(o.PIDs),
    });
  }
  return { ts, containers };
}

export class PodmanService {
  /** returns ids of images that must not be deleted (own image, image of the updatable unit) */
  imageGuard: () => Promise<string[]> = async () => [];

  /**
   * Podman serves most libpod routes only with a version prefix (/v4.9.3/libpod/...);
   * unversioned paths answer 404. The prefix is taken from the ping header Libpod-Api-Version.
   */
  private base: string | null = null;

  constructor(
    private readonly client: PodmanClient,
    private readonly stopTimeoutSec: number,
    /** how long a restart of a systemd-managed (Quadlet) container waits for systemd to bring it back */
    private readonly systemdRestartWaitMs = 45_000,
  ) {}

  /** Socket exists, API answers _ping (unversioned by design). Learns the libpod API version. */
  async ping(): Promise<void> {
    await this.client.checkSocket();
    const res = await this.client.call("GET", "/libpod/_ping");
    if (res.status !== 200) {
      throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    }
    const h = res.headers["libpod-api-version"];
    const v = Array.isArray(h) ? h[0] : h;
    this.base = `/v${typeof v === "string" && /^\d+\.\d+\.\d+$/.test(v) ? v : FALLBACK_API_VERSION}`;
  }

  /** "/v<libpod api version>/libpod" */
  private async libpod(): Promise<string> {
    if (this.base === null) await this.ping();
    return `${this.base ?? `/v${FALLBACK_API_VERSION}`}/libpod`;
  }

  async version(): Promise<PodmanVersion> {
    const res = await this.client.call("GET", `${await this.libpod()}/version`);
    if (res.status !== 200) {
      throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    }
    const o = rec(json(res));
    const v = o.Version;
    const version = typeof v === "string" ? v : str(rec(v).Version) || null;
    return { version: version || null, apiVersion: str(o.ApiVersion) || str(o.APIVersion) || null };
  }

  /**
   * cgroup version and rootless mode of the host (libpod `info`, read-only), cached for 10 minutes: Podman ignores
   * resource limits (memory ...) of rootless containers on cgroup v1, which the master points out in its forms.
   */
  async hostRuntime(): Promise<{ cgroupVersion: "v1" | "v2" | null; rootless: boolean | null }> {
    const now = Date.now();
    if (this.runtimeCache && now - this.runtimeCache.at < 600_000) return this.runtimeCache.value;
    const res = await this.client.call("GET", `${await this.libpod()}/info`, { timeoutMs: 10_000 });
    if (res.status !== 200) throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    const host = rec(rec(json(res)).host);
    const cg = str(host.cgroupVersion);
    const rl = rec(host.security).rootless;
    const value = { cgroupVersion: cg === "v1" || cg === "v2" ? (cg as "v1" | "v2") : null, rootless: typeof rl === "boolean" ? rl : null };
    this.runtimeCache = { at: now, value };
    return value;
  }
  private runtimeCache?: { at: number; value: { cgroupVersion: "v1" | "v2" | null; rootless: boolean | null } };

  async list(): Promise<ContainerInfo[]> {
    await this.client.checkSocket();
    const res = await this.client.call("GET", `${await this.libpod()}/containers/json?all=true`);
    if (res.status !== 200) {
      throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    }
    const arr = json(res);
    return Array.isArray(arr) ? arr.map(mapListItem) : [];
  }

  async inspect(id: string): Promise<ContainerInfo> {
    this.assertId(id);
    await this.client.checkSocket();
    const res = await this.client.call("GET", `${await this.libpod()}/containers/${id}/json`);
    if (res.status === 404) throw new PodmanError("CONTAINER_NOT_FOUND", "Container not found", 404);
    if (res.status !== 200) {
      throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    }
    const info = mapInspect(json(res));
    if (info.podId && !info.podName) info.podName = (await this.podNameOf(info.podId)) ?? null;
    return info;
  }

  /** Podman 5 inspect only knows the pod id; the name comes from the pod list (best effort). */
  private async podNameOf(podId: string): Promise<string | undefined> {
    try {
      return (await this.listPods()).find((p) => p.id === podId)?.name || undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Runs one command in a running container and returns its output and exit code. The command runs attached; at the
   * time or size limit the connection is closed, which stops it (seen with Podman 4.9; an exec cannot be killed otherwise).
   */
  async exec(id: string, req: ExecRequest): Promise<ExecResult> {
    this.assertId(id);
    await this.client.checkSocket();
    const lp = await this.libpod();
    const created = await this.client.call("POST", `${lp}/containers/${id}/exec`, {
      json: { Cmd: req.cmd, AttachStdout: true, AttachStderr: true, AttachStdin: false, Tty: false, Privileged: false },
      timeoutMs: 15_000,
    });
    if (created.status === 404) throw new PodmanError("CONTAINER_NOT_FOUND", "Container not found", 404);
    if (created.status === 409) throw new PodmanError("INVALID_PARAM", "The container is not running");
    if (created.status !== 201) throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(created), created.status);
    const execId = str(rec(json(created)).Id);
    if (!/^[a-f0-9]{12,64}$/.test(execId)) throw new PodmanError("PODMAN_API_ERROR", "Podman did not report an exec id");
    const s = await this.client.stream(`${lp}/exec/${execId}/start`, { Detach: false, Tty: false }, { timeoutMs: req.timeoutSec * 1000, maxBytes: EXEC_MAX_OUTPUT * 3 });
    if (s.status !== 200 && !(s.timedOut && s.status === 0)) throw new PodmanError("PODMAN_API_ERROR", s.body.toString("utf8").slice(0, 300) || `Podman returned HTTP ${s.status}`, s.status);
    const { stdout, stderr } = demux(s.body);
    const [so, soCut] = clip(stdout, EXEC_MAX_OUTPUT);
    const [se, seCut] = clip(stderr, EXEC_MAX_OUTPUT);
    let exitCode: number | null = null;
    if (!s.timedOut && !s.truncated) {
      const info = await this.client.call("GET", `${lp}/exec/${execId}/json`, { timeoutMs: 10_000 }).catch(() => null);
      if (info && info.status === 200) {
        const o = rec(json(info));
        if (o.Running !== true && typeof o.ExitCode === "number") exitCode = o.ExitCode;
      }
    }
    return { exitCode, stdout: so, stderr: se, truncated: s.truncated || soCut || seCut, timedOut: s.timedOut };
  }

  /**
   * Removes a container that is stopped and not managed by systemd/Quadlet (label PODMAN_SYSTEMD_UNIT), never a pod's
   * infra container. No force, and volumes are kept. Checked here, whatever the master shows.
   */
  async deleteContainer(id: string): Promise<{ id: string; name: string; image: string }> {
    this.assertId(id);
    await this.client.checkSocket();
    const lp = await this.libpod();
    const res = await this.client.call("GET", `${lp}/containers/${id}/json`);
    if (res.status === 404) throw new PodmanError("CONTAINER_NOT_FOUND", "Container not found", 404);
    if (res.status !== 200) throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    const raw = rec(json(res));
    const info = mapInspect(raw);
    if (info.systemdUnit) throw new PodmanError("MANAGED_BY_SYSTEMD", `The container is managed by systemd (${info.systemdUnit.slice(0, 80)}); remove its unit instead`, 409);
    if (raw.IsInfra === true) throw new PodmanError("CONTAINER_PROTECTED", "The infra container of a pod cannot be deleted", 409);
    if (!["exited", "stopped", "created", "configured", "initialized"].includes(info.state)) throw new PodmanError("CONTAINER_RUNNING", "The container must be stopped first", 409);
    const del = await this.client.call("DELETE", `${lp}/containers/${info.id}?force=false&v=false`, { timeoutMs: 30_000 });
    if (del.status === 404) throw new PodmanError("CONTAINER_NOT_FOUND", "Container not found", 404);
    if (del.status === 409) throw new PodmanError("CONTAINER_RUNNING", "The container is in use and cannot be deleted now", 409);
    if (del.status !== 200 && del.status !== 204) throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(del), del.status);
    return { id: info.id, name: info.name, image: info.image };
  }

  /** The settings of a container as the create form knows them (read-only; see config.ts). */
  async containerConfig(id: string): Promise<ContainerConfig> {
    this.assertId(id);
    await this.client.checkSocket();
    const lp = await this.libpod();
    const res = await this.client.call("GET", `${lp}/containers/${id}/json`);
    if (res.status === 404) throw new PodmanError("CONTAINER_NOT_FOUND", "Container not found", 404);
    if (res.status !== 200) throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    const raw = json(res);
    const imageId = str(rec(raw).Image);
    let image: unknown;
    if (/^[a-f0-9]{12,64}$/.test(imageId)) {
      // the image tells which settings are only its defaults; without it they are simply all listed
      const ir = await this.client.call("GET", `${lp}/images/${imageId}/json`).catch(() => null);
      if (ir && ir.status === 200) image = json(ir);
    }
    const podId = str(rec(raw).Pod);
    return mapContainerConfig(raw, image, podId && !str(rec(raw).PodName) ? await this.podNameOf(podId) : undefined);
  }

  /** Last `tail` lines (stdout and stderr, with timestamps). `tail` must be validated by the caller. */
  async logs(id: string, tail: number): Promise<LogLine[]> {
    this.assertId(id);
    await this.client.checkSocket();
    const lp = await this.libpod();
    let res: PodmanResponse;
    try {
      res = await this.client.call("GET", `${lp}/containers/${id}/logs?stdout=true&stderr=true&tail=${tail}&timestamps=true`, { maxBytes: 4 * 1024 * 1024 });
    } catch (e) {
      if (e instanceof PodmanError && e.message === TOO_LARGE_MESSAGE) throw new PodmanError("LOGS_TOO_LARGE", "Log output too large", e.upstreamStatus);
      throw e;
    }
    if (res.status === 404) throw new PodmanError("CONTAINER_NOT_FOUND", "Container not found", 404);
    if (res.status !== 200) throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    return parseLogStream(res.body, tail);
  }

  /** Control of Quadlet containers through systemd (set by the agent when SYSTEMD_CONTROL is on). */
  systemd?: SystemdControl;

  async act(id: string, action: ContainerAction): Promise<{ changed: boolean; container: ContainerInfo }> {
    this.assertId(id);
    await this.client.checkSocket();
    const t = this.stopTimeoutSec;
    const lp = await this.libpod();
    const before = await this.inspect(id).catch(() => null);
    // a container that a Quadlet unit runs: systemd starts, stops and restarts the unit (the container is deleted when it stops)
    if (this.systemd && before?.systemdUnit && (await this.systemd.manages(before.systemdUnit))) return this.actViaSystemd(id, before, before.systemdUnit, action);
    if (action === "restart") {
      const unit = await this.quadletUnit(id);
      if (unit) return this.restartViaSystemd(id, unit);
    }
    const path =
      action === "start"
        ? `${lp}/containers/${id}/start`
        : action === "stop"
          ? `${lp}/containers/${id}/stop?timeout=${t}`
          : `${lp}/containers/${id}/restart?t=${t}`;
    const res = await this.client.call("POST", path);
    if (res.status === 404) throw new PodmanError("CONTAINER_NOT_FOUND", "Container not found", 404);
    if (res.status !== 204 && res.status !== 304) {
      throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    }
    try {
      return { changed: res.status === 204, container: await this.inspect(id) };
    } catch (e) {
      // a container created with --rm (Quadlet) is gone as soon as it has stopped: that is the result, not an error
      if (action === "stop" && before && e instanceof PodmanError && e.code === "CONTAINER_NOT_FOUND") return { changed: res.status === 204, container: { ...before, state: "exited", status: "exited" } };
      throw e;
    }
  }

  private async actViaSystemd(id: string, before: ContainerInfo, unit: string, action: ContainerAction): Promise<{ changed: boolean; container: ContainerInfo }> {
    const r = await this.systemd!.act(unit, action);
    // systemd is still stopping or starting it: report the state in between
    if (r.pending) return { changed: true, container: { ...before, state: action === "stop" ? "deactivating" : "activating", status: r.activeState } };
    if (action === "stop") return { changed: r.changed, container: { ...before, state: "exited", status: "exited" } };
    const nid = await this.waitUnitContainer(unit, 20_000);
    return { changed: r.changed, container: nid ? await this.inspect(nid) : { ...before, state: "running", status: "running" } };
  }

  /** Id of the running container of a systemd unit (label PODMAN_SYSTEMD_UNIT), waiting up to `ms` for it to appear. */
  private async waitUnitContainer(unit: string, ms: number): Promise<string | null> {
    const lp = await this.libpod();
    const filters = encodeURIComponent(JSON.stringify({ label: [`PODMAN_SYSTEMD_UNIT=${unit}`], status: ["running"] }));
    const deadline = Date.now() + ms;
    for (;;) {
      const r = await this.client.call("GET", `${lp}/containers/json?filters=${filters}`);
      const arr = r.status === 200 ? json(r) : [];
      const nid = Array.isArray(arr) ? str(rec(arr[0]).Id) : "";
      if (/^[a-f0-9]{64}$/.test(nid)) return nid;
      if (Date.now() >= deadline) return null;
      await new Promise((ok) => setTimeout(ok, 500));
    }
  }

  /**
   * Unit name if the container was started by a systemd unit (Quadlet) with --rm: such a container is deleted when it
   * stops, so a Podman "restart" races against systemd (which recreates it with the same ports -> "address already in use").
   */
  private async quadletUnit(id: string): Promise<string | null> {
    const res = await this.client.call("GET", `${await this.libpod()}/containers/${id}/json`);
    if (res.status !== 200) return null;
    const o = rec(json(res));
    const unit = rec(rec(o.Config).Labels)["PODMAN_SYSTEMD_UNIT"];
    return typeof unit === "string" && /^[A-Za-z0-9_.@:-]{1,128}$/.test(unit) && rec(o.HostConfig).AutoRemove === true ? unit : null;
  }

  /** Restart of a Quadlet container: stop it and let systemd (Restart=) start the unit again; wait until it runs. */
  private async restartViaSystemd(id: string, unit: string): Promise<{ changed: boolean; container: ContainerInfo }> {
    const lp = await this.libpod();
    const res = await this.client.call("POST", `${lp}/containers/${id}/stop?timeout=${this.stopTimeoutSec}`);
    if (res.status !== 204 && res.status !== 304 && res.status !== 404) throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    const filters = encodeURIComponent(JSON.stringify({ label: [`PODMAN_SYSTEMD_UNIT=${unit}`], status: ["running"] }));
    const deadline = Date.now() + this.systemdRestartWaitMs;
    for (;;) {
      const r = await this.client.call("GET", `${lp}/containers/json?filters=${filters}`);
      const arr = r.status === 200 ? json(r) : [];
      const nid = Array.isArray(arr) ? str(rec(arr[0]).Id) : "";
      if (/^[a-f0-9]{64}$/.test(nid)) return { changed: true, container: await this.inspect(nid) };
      if (Date.now() >= deadline) break;
      await new Promise((ok) => setTimeout(ok, 500));
    }
    throw new PodmanError("SYSTEMD_NOT_RESTARTED", `Stopped, but systemd did not start ${unit} again (Restart= missing in the unit?)`, 409);
  }

  private storageCache: { at: number; value: StorageInfo } | null = null;
  private storagePending: Promise<StorageInfo> | null = null;

  /** `podman system df` can be slow with many images: cached for a minute, concurrent calls share one query. */
  async storage(): Promise<StorageInfo> {
    const now = Date.now();
    if (this.storageCache && now - this.storageCache.at < STORAGE_TTL_MS) return this.storageCache.value;
    if (!this.storagePending) {
      this.storagePending = (async () => {
        try {
          await this.client.checkSocket();
          const res = await this.client.call("GET", `${await this.libpod()}/system/df`, { timeoutMs: STORAGE_TIMEOUT_MS });
          if (res.status !== 200) throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
          const value = mapStorage(json(res));
          this.storageCache = { at: Date.now(), value };
          return value;
        } finally {
          this.storagePending = null;
        }
      })();
    }
    return this.storagePending;
  }

  /** Selected fields of the raw container inspect, for the agent's own update check. */
  async inspectSelf(id: string): Promise<{ imageName: string; imageId: string; labels: Record<string, string> }> {
    this.assertId(id);
    await this.client.checkSocket();
    const res = await this.client.call("GET", `${await this.libpod()}/containers/${id}/json`);
    if (res.status === 404) throw new PodmanError("CONTAINER_NOT_FOUND", "Container not found", 404);
    if (res.status !== 200) throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    const o = rec(json(res));
    const labels: Record<string, string> = {};
    for (const [k, v] of Object.entries(rec(rec(o.Config).Labels))) if (typeof v === "string") labels[k] = v;
    return { imageName: str(o.ImageName), imageId: str(o.Image), labels };
  }

  /** The container started by the given systemd unit (label PODMAN_SYSTEMD_UNIT), with image name/id; null if none exists. */
  async findUnitContainer(unit: string): Promise<{ id: string; imageName: string; imageId: string } | null> {
    if (!/^[A-Za-z0-9_.@-]{1,64}$/.test(unit)) return null;
    await this.client.checkSocket();
    const filters = encodeURIComponent(JSON.stringify({ label: [`PODMAN_SYSTEMD_UNIT=${unit}.service`] }));
    const res = await this.client.call("GET", `${await this.libpod()}/containers/json?all=true&filters=${filters}`);
    if (res.status !== 200) throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    const arr = json(res);
    const first = Array.isArray(arr) ? rec(arr[0]) : {};
    const id = str(first.Id);
    if (!/^[a-f0-9]{64}$/.test(id)) return null;
    const s = await this.inspectSelf(id);
    return { id, imageName: s.imageName, imageId: s.imageId };
  }

  private hostNameCache: { at: number; value: string | undefined } | null = null;

  /** The real host name as Podman reports it (cached for 10 minutes); undefined if it cannot be read. */
  async hostName(): Promise<string | undefined> {
    if (this.hostNameCache && Date.now() - this.hostNameCache.at < 600_000) return this.hostNameCache.value;
    await this.client.checkSocket();
    const res = await this.client.call("GET", `${await this.libpod()}/info`);
    let value: string | undefined;
    if (res.status === 200) {
      const h = rec(rec(json(res)).host).hostname;
      if (typeof h === "string" && /^[A-Za-z0-9._-]{1,253}$/.test(h)) value = h;
    }
    this.hostNameCache = { at: Date.now(), value };
    return value;
  }

  /** Counts of containers per image id (all containers, running or not). */
  private async imageUsage(): Promise<Map<string, number>> {
    const res = await this.client.call("GET", `${await this.libpod()}/containers/json?all=true`);
    if (res.status !== 200) throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    const m = new Map<string, number>();
    const arr = json(res);
    if (Array.isArray(arr)) for (const c of arr) {
      const id = str(rec(c).ImageID).replace(/^sha256:/, "");
      if (id) m.set(id, (m.get(id) ?? 0) + 1);
    }
    return m;
  }

  async listImages(): Promise<ImageInfo[]> {
    await this.client.checkSocket();
    const res = await this.client.call("GET", `${await this.libpod()}/images/json`);
    if (res.status !== 200) throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    const [usage, guard] = await Promise.all([this.imageUsage(), this.imageGuard().catch(() => [] as string[])]);
    const arr = json(res);
    const out = (Array.isArray(arr) ? arr : []).map((r) => {
      const id = str(rec(r).Id).replace(/^sha256:/, "");
      return mapImage(r, usage.get(id) ?? 0, guard.includes(id));
    });
    return out.sort((a, b) => (a.tags[0] ?? "~").localeCompare(b.tags[0] ?? "~"));
  }

  /**
   * Removes an image, or only one tag of it (`tag` given and the image has other tags). Refuses images that are in use
   * (409 IMAGE_IN_USE) and the protected ones (409 IMAGE_PROTECTED); never forces.
   */
  async deleteImage(id: string, tag?: string): Promise<ImageDeleteResult> {
    if (!isValidContainerId(id)) throw new PodmanError("IMAGE_NOT_FOUND", "Image not found", 404);
    if (tag !== undefined && !/^[A-Za-z0-9._\-/:@]{1,255}$/.test(tag)) throw new PodmanError("INVALID_PARAM", "Invalid tag", 400);
    const img = (await this.listImages()).find((i) => i.id === id || (id.length < 64 && i.id.startsWith(id)));
    if (!img) throw new PodmanError("IMAGE_NOT_FOUND", "Image not found", 404);
    if (tag !== undefined && !img.tags.includes(tag)) throw new PodmanError("IMAGE_NOT_FOUND", "Tag not found on this image", 404);
    if (img.protected) throw new PodmanError("IMAGE_PROTECTED", "Image is used by the agent or by the unit it updates", 409);
    const untag = tag !== undefined && img.tags.length > 1;
    if (!untag && img.containers > 0) throw new PodmanError("IMAGE_IN_USE", `Image is used by ${img.containers} container(s)`, 409);
    const ref = untag ? tag! : img.id;
    const res = await this.client.call("DELETE", `${await this.libpod()}/images/${encodeURIComponent(ref).replace(/%2F/g, "/")}?force=false`);
    if (res.status === 404) throw new PodmanError("IMAGE_NOT_FOUND", "Image not found", 404);
    if (res.status === 409) throw new PodmanError("IMAGE_IN_USE", upstreamMessage(res), 409);
    if (res.status !== 200) throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    return { result: untag ? "untagged" : "removed" };
  }

  /**
   * Counters of all running containers (Podman serves them only with cgroup v2; cgroup v1 hosts answer 409).
   * Percentages are not taken from Podman: the master derives rates from two reports.
   */
  async containerStats(): Promise<StatsReport> {
    await this.client.checkSocket();
    const ts = Date.now();
    const res = await this.client.call("GET", `${await this.libpod()}/containers/stats?stream=false`, { timeoutMs: 20_000 });
    if (res.status === 409 || /cgroup v2/i.test(upstreamMessage(res))) throw new PodmanError("STATS_UNAVAILABLE", upstreamMessage(res), 409);
    if (res.status !== 200) throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    return mapStats(json(res), ts);
  }

  /** Volumes with usage (from the "dangling" filter) and, if the host answers in time, their size. */
  async listVolumes(): Promise<VolumeInfo[]> {
    await this.client.checkSocket();
    const base = await this.libpod();
    const res = await this.client.call("GET", `${base}/volumes/json`);
    if (res.status !== 200) throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    const unusedNames = new Set<string>();
    const filters = encodeURIComponent(JSON.stringify({ dangling: ["true"] }));
    const un = await this.client.call("GET", `${base}/volumes/json?filters=${filters}`);
    if (un.status !== 200) throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(un), un.status);
    const ua = json(un);
    if (Array.isArray(ua)) for (const v of ua) unusedNames.add(str(rec(v).Name));
    // sizes come from the (slow) storage report; without it the list is still complete
    let sizes: Map<string, number> | null = null;
    try {
      const df = await this.client.call("GET", `${base}/system/df`, { timeoutMs: 8000 });
      if (df.status === 200) {
        sizes = new Map();
        const vols = rec(json(df)).Volumes;
        if (Array.isArray(vols)) for (const v of vols) sizes.set(str(rec(v).VolumeName), num(rec(v).Size));
      }
    } catch {
      sizes = null;
    }
    const arr = json(res);
    return (Array.isArray(arr) ? arr : []).map((v) => mapVolume(v, unusedNames.has(str(rec(v).Name)), sizes)).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Removes one volume that no container uses; never forces (Podman answers 409 for a used volume). */
  async removeVolume(name: string): Promise<RemoveResult> {
    if (!isValidResourceName(name)) throw new PodmanError("VOLUME_NOT_FOUND", "Volume not found", 404);
    await this.client.checkSocket();
    const res = await this.client.call("DELETE", `${await this.libpod()}/volumes/${encodeURIComponent(name)}?force=false`);
    if (res.status === 404) throw new PodmanError("VOLUME_NOT_FOUND", "Volume not found", 404);
    if (res.status === 409) throw new PodmanError("VOLUME_IN_USE", upstreamMessage(res), 409);
    if (res.status !== 204 && res.status !== 200) throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    return { result: "removed" };
  }

  /** Networks with the running containers attached to each. */
  async listNetworks(): Promise<NetworkInfo[]> {
    await this.client.checkSocket();
    const base = await this.libpod();
    const res = await this.client.call("GET", `${base}/networks/json`);
    if (res.status !== 200) throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    const cr = await this.client.call("GET", `${base}/containers/json`);
    const users = new Map<string, string[]>();
    if (cr.status === 200) {
      const cs = json(cr);
      if (Array.isArray(cs)) for (const c of cs) {
        const o = rec(c);
        const names = Array.isArray(o.Names) ? o.Names.filter((n): n is string => typeof n === "string") : [];
        for (const n of Array.isArray(o.Networks) ? o.Networks : []) if (typeof n === "string") users.set(n, [...(users.get(n) ?? []), ...names.slice(0, 1)]);
      }
    }
    const arr = json(res);
    return (Array.isArray(arr) ? arr : []).map((n) => mapNetwork(n, users.get(str(rec(n).name)) ?? [])).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Removes one network that nothing uses; the default network and networks in use are refused. */
  async removeNetwork(name: string): Promise<RemoveResult> {
    if (!isValidResourceName(name)) throw new PodmanError("NETWORK_NOT_FOUND", "Network not found", 404);
    if (name === "podman") throw new PodmanError("NETWORK_PROTECTED", "The default network cannot be removed", 409);
    await this.client.checkSocket();
    const res = await this.client.call("DELETE", `${await this.libpod()}/networks/${encodeURIComponent(name)}?force=false`);
    if (res.status === 404) throw new PodmanError("NETWORK_NOT_FOUND", "Network not found", 404);
    if (res.status === 409) throw new PodmanError("NETWORK_IN_USE", upstreamMessage(res), 409);
    // Podman 5 answers a network that still has containers with 500 "network is being used"
    if (res.status === 500 && /being used|associated containers/i.test(upstreamMessage(res))) throw new PodmanError("NETWORK_IN_USE", upstreamMessage(res), 409);
    if (res.status !== 200) throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    // Podman reports a refusal inside a 200 answer: [{"Name": "...", "Err": "..."}]
    const arr = json(res);
    const err = Array.isArray(arr) ? str(rec(arr[0]).Err) : "";
    if (err) throw new PodmanError(/being used|in use|has containers/i.test(err) ? "NETWORK_IN_USE" : "PODMAN_API_ERROR", err.slice(0, 200), 409);
    return { result: "removed" };
  }

  /** Removes dangling images that no container uses. */
  async pruneImages(): Promise<ImagePruneResult> {
    await this.client.checkSocket();
    const filters = encodeURIComponent(JSON.stringify({ dangling: ["true"] }));
    const res = await this.client.call("POST", `${await this.libpod()}/images/prune?all=false&filters=${filters}`, { timeoutMs: 120_000 });
    if (res.status !== 200) throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    const arr = json(res);
    let removed = 0;
    let reclaimed = 0;
    if (Array.isArray(arr)) for (const r of arr) {
      const o = rec(r);
      if (o.Err) continue;
      removed++;
      reclaimed += num(o.Size);
    }
    return { removed, reclaimed };
  }

  /** Pulls an image (the registry is reached by the host's Podman) and returns its image id. */
  async pullImage(reference: string, timeoutMs: number): Promise<string> {
    if (!/^[A-Za-z0-9._\-/:@]{1,255}$/.test(reference)) throw new PodmanError("PODMAN_API_ERROR", "Invalid image reference");
    await this.client.checkSocket();
    const res = await this.client.call("POST", `${await this.libpod()}/images/pull?reference=${encodeURIComponent(reference)}&quiet=true`, { timeoutMs, maxBytes: 1024 * 1024 });
    if (res.status !== 200) throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    // Podman reports a failed pull inside a 200 response: {"error":"..."}
    const lines = res.body.toString("utf8").split("\n").map((l) => l.trim()).filter((l) => l !== "");
    let id = "";
    for (const l of lines) {
      let o: Rec;
      try {
        o = rec(JSON.parse(l));
      } catch {
        continue;
      }
      if (typeof o.error === "string" && o.error) throw new PodmanError("PODMAN_API_ERROR", o.error.slice(0, 300));
      if (typeof o.id === "string" && o.id) id = o.id;
    }
    if (!id) throw new PodmanError("PODMAN_API_ERROR", "Podman did not report an image id");
    return id;
  }

  /**
   * Creates and starts a container from a validated request. A container that was created but cannot be started
   * is removed again, so that no half-finished container is left behind.
   */
  async createContainer(req: CreateRequest): Promise<{ id: string; name: string; warnings: string[] }> {
    await this.client.checkSocket();
    const lp = await this.libpod();
    const res = await this.client.call("POST", `${lp}/containers/create`, { json: libpodSpec(req), timeoutMs: 60_000 });
    // Podman 4 answers 409, Podman 5 answers 500 with "the container name ... is already in use"
    if (res.status === 409 || (res.status === 500 && /name .*is already in use|that name is already in use/i.test(res.body.toString("utf8").slice(0, 2000)))) {
      throw new PodmanError("NAME_IN_USE", `Container name "${req.name}" is already in use`, 409);
    }
    if (res.status !== 201) throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    const out = rec(json(res));
    const id = str(out.Id);
    if (!/^[a-f0-9]{64}$/.test(id)) throw new PodmanError("PODMAN_API_ERROR", "Podman did not report a container id");
    const warnings = Array.isArray(out.Warnings) ? out.Warnings.filter((w): w is string => typeof w === "string").map((w) => w.slice(0, 200)).slice(0, 5) : [];
    const started = await this.client.call("POST", `${lp}/containers/${id}/start`, { timeoutMs: 60_000 });
    if (started.status !== 204 && started.status !== 304) {
      await this.client.call("DELETE", `${lp}/containers/${id}?force=true`, { timeoutMs: 30_000 }).catch(() => undefined);
      throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(started), started.status);
    }
    return { id, name: req.name, warnings };
  }

  /** Creates an empty pod (it is not started; the infra container starts with the first container). */
  async createPod(req: CreatePodRequest): Promise<{ id: string; name: string }> {
    await this.client.checkSocket();
    const res = await this.client.call("POST", `${await this.libpod()}/pods/create`, { json: libpodPodSpec(req), timeoutMs: 60_000 });
    if (res.status === 409) throw new PodmanError("NAME_IN_USE", `Pod name "${req.name}" is already in use`, 409);
    if (res.status !== 201) throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    const id = str(rec(json(res)).Id);
    if (!/^[a-f0-9]{64}$/.test(id)) throw new PodmanError("PODMAN_API_ERROR", "Podman did not report a pod id");
    return { id, name: req.name };
  }

  /**
   * Plays a checked Kubernetes plan (see kube.ts) like `podman kube play`: pods and their containers are created and
   * started. A name that is already taken is refused, nothing is replaced. If Podman fails halfway, the pods this
   * call created are removed again.
   */
  async playKube(plan: KubePlan): Promise<{ pods: { id: string; name: string; containers: number }[] }> {
    await this.client.checkSocket();
    const lp = await this.libpod();
    const before = await this.listPods();
    const taken = new Set(before.map((p) => p.name));
    for (const p of plan.pods) {
      const clash = p.kind === "Pod" ? taken.has(p.name) : before.some((x) => x.name === `${p.name}-pod` || x.name.startsWith(`${p.name}-pod-`));
      if (clash) throw new PodmanError("NAME_IN_USE", `A pod for "${p.name}" already exists`, 409);
    }
    const known = new Set(before.map((p) => p.id));
    const cleanup = async () => {
      const after = await this.listPods().catch(() => [] as PodInfo[]);
      for (const p of after) if (!known.has(p.id)) await this.client.call("DELETE", `${lp}/pods/${p.id}?force=true`, { timeoutMs: 60_000 }).catch(() => undefined);
    };
    let res;
    try {
      res = await this.client.call("POST", `${lp}/play/kube?start=true`, { text: { body: kubeBody(plan), contentType: "application/x-yaml" }, timeoutMs: 300_000 });
    } catch (e) {
      await cleanup();
      throw e;
    }
    if (res.status !== 200) {
      await cleanup();
      if (res.status === 409 || /already (exists|in use)|name .*is in use/i.test(res.body.toString("utf8").slice(0, 2000))) throw new PodmanError("NAME_IN_USE", "A pod or container with this name already exists", 409);
      throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    }
    const out = rec(json(res));
    const errors: string[] = [];
    const created: { id: string; containers: number }[] = [];
    for (const p of Array.isArray(out.Pods) ? out.Pods : []) {
      const o = rec(p);
      const id = str(o.ID);
      if (/^[a-f0-9]{64}$/.test(id)) created.push({ id, containers: Array.isArray(o.Containers) ? o.Containers.length : 0 });
      for (const e of Array.isArray(o.ContainerErrors) ? o.ContainerErrors : []) if (typeof e === "string") errors.push(e.slice(0, 200));
    }
    if (errors.length > 0 || created.length === 0) {
      await cleanup();
      throw new PodmanError("PODMAN_API_ERROR", errors.length ? errors.slice(0, 3).join("; ") : "Podman did not create a pod");
    }
    const now = await this.listPods();
    return { pods: created.map((c) => ({ id: c.id, name: now.find((p) => p.id === c.id)?.name ?? c.id.slice(0, 12), containers: c.containers })) };
  }

  async listPods(): Promise<PodInfo[]> {
    await this.client.checkSocket();
    const res = await this.client.call("GET", `${await this.libpod()}/pods/json`);
    if (res.status !== 200) throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    const arr = json(res);
    const pods = Array.isArray(arr) ? arr.map(mapPod) : [];
    // a pod counts as managed by systemd if the pod or one of its containers carries the unit label
    if (pods.some((p) => !p.systemdUnit)) {
      const cr = await this.client.call("GET", `${await this.libpod()}/containers/json?all=true`).catch(() => null);
      if (cr && cr.status === 200) {
        const list = json(cr);
        const units = new Map<string, string>();
        for (const c of Array.isArray(list) ? list.map(mapListItem) : []) if (c.podId && c.systemdUnit && !units.has(c.podId)) units.set(c.podId, c.systemdUnit);
        for (const p of pods) if (!p.systemdUnit) p.systemdUnit = units.get(p.id) ?? null;
      }
    }
    return pods;
  }

  /**
   * Removes a stopped pod that systemd/Quadlet does not manage, with its infra container and all its containers
   * (like `podman pod rm`). No force, volumes are kept. Checked here, whatever the master shows.
   */
  async deletePod(id: string): Promise<{ id: string; name: string; containers: string[] }> {
    this.assertId(id);
    const pod = await this.pod(id);
    if (pod.systemdUnit) throw new PodmanError("MANAGED_BY_SYSTEMD", `The pod is managed by systemd (${pod.systemdUnit.slice(0, 80)}); remove its unit instead`, 409);
    const stopped = ["exited", "stopped", "created"].includes(pod.status) && !pod.containers.some((c) => c.state === "running" || c.state === "paused");
    if (!stopped) throw new PodmanError("POD_RUNNING", "The pod must be stopped first", 409);
    const del = await this.client.call("DELETE", `${await this.libpod()}/pods/${pod.id}?force=false`, { timeoutMs: 60_000 });
    if (del.status === 404) throw new PodmanError("POD_NOT_FOUND", "Pod not found", 404);
    if (del.status === 409) throw new PodmanError("POD_RUNNING", "The pod is in use and cannot be deleted now", 409);
    if (del.status !== 200 && del.status !== 204) throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(del), del.status);
    return { id: pod.id, name: pod.name, containers: pod.containers.filter((c) => !c.infra).map((c) => c.name) };
  }

  /** Found by id prefix (12-64 hex chars) in the pod list. */
  async pod(id: string): Promise<PodInfo> {
    this.assertId(id);
    const p = (await this.listPods()).find((x) => x.id === id || (id.length < 64 && x.id.startsWith(id)));
    if (!p) throw new PodmanError("POD_NOT_FOUND", "Pod not found", 404);
    return p;
  }

  /**
   * Logs of all (non-infra) containers of a pod, merged by timestamp; podman has no pod-logs API route
   * (`podman pod logs` merges on the client). Containers whose logs cannot be read are reported in `skipped`.
   */
  async podLogs(id: string, tail: number): Promise<PodLogs> {
    const pod = await this.pod(id);
    const members = pod.containers.filter((c) => !c.infra).slice(0, MAX_POD_LOG_CONTAINERS);
    const results = await Promise.all(
      members.map(async (c) => {
        try {
          return { c, lines: await this.logs(c.id, tail), err: null as PodmanError | null };
        } catch (e) {
          if (e instanceof PodmanError && e.code !== "SOCKET_MISSING" && e.code !== "SOCKET_UNREACHABLE" && e.code !== "PODMAN_TIMEOUT") return { c, lines: [] as LogLine[], err: e };
          throw e;
        }
      }),
    );
    const failed = results.filter((r) => r.err);
    if (members.length > 0 && failed.length === members.length) throw failed[0]!.err!;
    return { tail, lines: mergeLogs(results.map((r) => ({ name: r.c.name || r.c.id.slice(0, 12), lines: r.lines })), tail), skipped: failed.map((r) => r.c.name || r.c.id.slice(0, 12)) };
  }

  async podAct(id: string, action: ContainerAction): Promise<{ changed: boolean; pod: PodInfo }> {
    const pod = await this.pod(id); // also resolves a short id to the full id
    const t = this.stopTimeoutSec;
    const lp = await this.libpod();
    const path =
      action === "start"
        ? `${lp}/pods/${pod.id}/start`
        : action === "stop"
          ? `${lp}/pods/${pod.id}/stop?t=${t}`
          : `${lp}/pods/${pod.id}/restart`;
    const res = await this.client.call("POST", path);
    if (res.status === 404) throw new PodmanError("POD_NOT_FOUND", "Pod not found", 404);
    if (res.status !== 200 && res.status !== 204 && res.status !== 304) {
      throw new PodmanError("PODMAN_API_ERROR", upstreamMessage(res), res.status);
    }
    return { changed: res.status !== 304, pod: await this.pod(pod.id) };
  }

  private assertId(id: string): void {
    if (!isValidContainerId(id)) throw new Error("invalid container id");
  }
}
