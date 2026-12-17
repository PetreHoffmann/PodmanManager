import type { ApiResponse, AppLogLine, ContainerAction } from "../../../../shared/types/index.js";
import { PodmanError } from "../podman/client.js";
import { IMAGE_RE, parseCreatePodRequest, parseCreateRequest } from "../podman/create.js";
import { parseKubeYaml } from "../podman/kube.js";
import { parseExecRequest } from "../podman/exec.js";
import { UNIT_RE, type QuadletAction, type SystemdControl } from "../systemd/quadlet.js";
import type { ExecSettings } from "../config/config.js";
import { isValidContainerId, isValidPodId, type PodmanService } from "../podman/service.js";
import { collectHealth } from "../services/health.js";
import type { PeerUpdater, SelfUpdater } from "../services/update.js";

export interface Logger {
  info(msg: string): void;
  error(msg: string): void;
}

const ACTIONS: ReadonlySet<string> = new Set(["start", "stop", "restart"]);
const DEFAULT_TAIL = 150;
const MAX_TAIL = 500;
const PULL_TIMEOUT_MS = 300_000;

/** What a route answers: HTTP status, JSON body and extra headers. The HTTP server sends it; the master calls the handler in-process for its own host. */
export interface Reply {
  status: number;
  body: ApiResponse<unknown>;
  headers?: Record<string, string>;
}

/** `body` is the parsed JSON body; only the routes that need one (create container, pull image) get it. */
export type AgentHandler = (method: string, pathname: string, query: URLSearchParams, body?: unknown) => Promise<Reply>;

export interface HandlerDeps {
  agentId: string;
  podman: PodmanService;
  log: Logger;
  /** the agent's own log lines (GET /agent/logs) */
  logs?: { tail(n: number): AppLogLine[] };
  updater?: SelfUpdater;
  peer?: PeerUpdater;
  /** running commands in containers (off by default) */
  exec?: ExecSettings;
  /** control of Quadlet containers through systemd (off unless SYSTEMD_CONTROL is set) */
  systemd?: SystemdControl;
  /** real name of the host (the in-process agent of the master runs in a container, where the host name is the container id) */
  hostName?: () => Promise<string | undefined>;
}

const reply = (status: number, body: ApiResponse<unknown>, headers?: Record<string, string>): Reply => ({ status, body, ...(headers ? { headers } : {}) });
const failR = (status: number, code: string, message: string, headers?: Record<string, string>): Reply => reply(status, { ok: false, error: { code, message } }, headers);

function statusFor(e: PodmanError): number {
  switch (e.code) {
    case "CONTAINER_NOT_FOUND":
    case "POD_NOT_FOUND":
    case "IMAGE_NOT_FOUND":
    case "VOLUME_NOT_FOUND":
    case "NETWORK_NOT_FOUND":
      return 404;
    case "IMAGE_IN_USE":
    case "IMAGE_PROTECTED":
    case "VOLUME_IN_USE":
    case "STATS_UNAVAILABLE":
    case "NETWORK_IN_USE":
    case "NETWORK_PROTECTED":
    case "SYSTEMD_NOT_RESTARTED":
    case "NAME_IN_USE":
    case "MANAGED_BY_SYSTEMD":
    case "CONTAINER_RUNNING":
    case "CONTAINER_PROTECTED":
    case "POD_RUNNING":
    case "UNIT_PROTECTED":
    case "UNIT_FAILED":
      return 409;
    case "SYSTEMD_DISABLED":
      return 403;
    case "UNIT_NOT_FOUND":
      return 404;
    case "SYSTEMD_UNAVAILABLE":
      return 503;
    case "INVALID_PARAM":
      return 400;
    case "SOCKET_MISSING":
    case "SOCKET_UNREACHABLE":
      return 503;
    case "PODMAN_TIMEOUT":
      return 504;
    default:
      return e.upstreamStatus === 409 ? 409 : 502;
  }
}

/** The routes of the agent API without any HTTP: authentication, rate limiting and body handling belong to the caller. */
export function createAgentHandler(deps: HandlerDeps): AgentHandler {
  const { podman, log, updater, peer } = deps;
  let statsUnavailableLogged = false;
  return async (method, pathname, query, body) => {
    try {
    const segs = pathname.split("/").filter(Boolean);

    if (segs[0] !== "api" || segs[1] !== "v1") return failR(404, "NOT_FOUND", "Not found");
    const route = segs.slice(2);

    if (route.length === 1 && route[0] === "health") {
      if (method !== "GET") return failR(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "GET" });
      return reply(200, { ok: true, data: await collectHealth(deps.agentId, podman, await deps.hostName?.().catch(() => undefined), deps.exec?.enabled === true, deps.systemd !== undefined) });
    }

    if (route.length === 2 && route[0] === "agent" && route[1] === "logs") {
      if (method !== "GET") return failR(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "GET" });
      const raw = query.get("tail");
      const tail = raw === null ? DEFAULT_TAIL : /^\d{1,3}$/.test(raw) ? Number(raw) : 0;
      if (tail < 1 || tail > MAX_TAIL) return failR(400, "INVALID_PARAM", `tail must be 1-${MAX_TAIL}`);
      return reply(200, { ok: true, data: { lines: deps.logs ? deps.logs.tail(tail) : [] } });
    }

    if (route.length === 2 && route[0] === "system" && route[1] === "storage") {
      if (method !== "GET") return failR(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "GET" });
      return reply(200, { ok: true, data: await podman.storage() });
    }

    if (route.length === 2 && route[0] === "system" && route[1] === "update") {
      if (method !== "GET" && method !== "POST") return failR(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "GET, POST" });
      if (!updater) return failR(404, "NOT_FOUND", "Not found");
      if (method === "GET") return reply(200, { ok: true, data: await updater.info() });
      const info = await updater.start();
      if (!info.possible) return failR(409, "UPDATE_NOT_POSSIBLE", info.reason ?? "not_possible");
      log.info(`update requested (state ${info.state})`);
      return reply(202, { ok: true, data: info });
    }

    if (route.length === 2 && route[0] === "system" && route[1] === "update-peer") {
      if (method !== "GET" && method !== "POST") return failR(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "GET, POST" });
      if (!peer) return failR(404, "NOT_FOUND", "Not found");
      if (method === "GET") return reply(200, { ok: true, data: await peer.info() });
      const info = await peer.start();
      if (!info.possible) return failR(409, "UPDATE_NOT_POSSIBLE", info.reason ?? "not_possible");
      log.info(`peer update requested (state ${info.state})`);
      return reply(202, { ok: true, data: info });
    }

    if (route[0] === "images") {
      if (route.length === 1) {
        if (method !== "GET") return failR(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "GET" });
        return reply(200, { ok: true, data: await podman.listImages() });
      }
      if (route.length === 2 && route[1] === "pull") {
        if (method !== "POST") return failR(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "POST" });
        const ref = typeof body === "object" && body !== null ? (body as { reference?: unknown }).reference : undefined;
        if (typeof ref !== "string" || !IMAGE_RE.test(ref)) return failR(400, "INVALID_PARAM", "Invalid image name");
        const id = await podman.pullImage(ref, PULL_TIMEOUT_MS);
        log.info(`image ${ref.slice(0, 80)} pulled (${id.slice(0, 12)})`);
        return reply(200, { ok: true, data: { id } });
      }
      if (route.length === 2 && route[1] === "prune") {
        if (method !== "POST") return failR(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "POST" });
        const r = await podman.pruneImages();
        log.info(`images pruned: ${r.removed} removed, ${r.reclaimed} bytes`);
        return reply(200, { ok: true, data: r });
      }
      if (route.length === 2) {
        if (method !== "DELETE") return failR(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "DELETE" });
        const tag = query.get("tag") ?? undefined;
        const r = await podman.deleteImage(route[1]!, tag);
        log.info(`image ${route[1]!.slice(0, 12)}${tag ? ` (${tag})` : ""} ${r.result}`);
        return reply(200, { ok: true, data: r });
      }
      return failR(404, "NOT_FOUND", "Not found");
    }

    if (route[0] === "stats" && route.length === 1) {
      if (method !== "GET") return failR(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "GET" });
      return reply(200, { ok: true, data: await podman.containerStats() });
    }

    if (route[0] === "volumes" || route[0] === "networks") {
      const vol = route[0] === "volumes";
      if (route.length === 1) {
        if (method !== "GET") return failR(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "GET" });
        return reply(200, { ok: true, data: vol ? await podman.listVolumes() : await podman.listNetworks() });
      }
      if (route.length === 2) {
        if (method !== "DELETE") return failR(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "DELETE" });
        const r = vol ? await podman.removeVolume(route[1]!) : await podman.removeNetwork(route[1]!);
        log.info(`${vol ? "volume" : "network"} ${route[1]!.slice(0, 64)} removed`);
        return reply(200, { ok: true, data: r });
      }
      return failR(404, "NOT_FOUND", "Not found");
    }

    if (route[0] === "kube" && route.length === 2 && route[1] === "play") {
      if (method !== "POST") return failR(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "POST" });
      const text = typeof body === "object" && body !== null ? (body as { yaml?: unknown }).yaml : undefined;
      const parsed = parseKubeYaml(text);
      if (!parsed.ok) return failR(400, "INVALID_PARAM", parsed.message);
      const r = await podman.playKube(parsed.plan);
      log.info(`kube play: ${r.pods.map((p) => `${p.name} (${p.id.slice(0, 12)}, ${p.containers} containers)`).join(", ")}`);
      return reply(201, { ok: true, data: r });
    }

    if (route[0] === "pods") {
      if (route.length === 1) {
        if (method === "POST") {
          const parsed = parseCreatePodRequest(body);
          if (!parsed.ok) return failR(400, "INVALID_PARAM", parsed.message);
          const r = await podman.createPod(parsed.req);
          log.info(`pod ${r.name} created (${r.id.slice(0, 12)})`);
          return reply(201, { ok: true, data: r });
        }
        if (method !== "GET") return failR(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "GET, POST" });
        return reply(200, { ok: true, data: await podman.listPods() });
      }
      const pid = route[1] ?? "";
      if (!isValidPodId(pid)) return failR(400, "INVALID_ID", "Invalid pod id");
      if (route.length === 2) {
        if (method === "DELETE") {
          const r = await podman.deletePod(pid);
          log.info(`pod ${r.name} deleted with ${r.containers.length} container(s) (${r.id.slice(0, 12)})`);
          return reply(200, { ok: true, data: r });
        }
        if (method !== "GET") return failR(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "GET, DELETE" });
        return reply(200, { ok: true, data: await podman.pod(pid) });
      }
      const paction = route[2] ?? "";
      if (route.length === 3 && paction === "logs") {
        if (method !== "GET") return failR(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "GET" });
        const raw = query.get("tail");
        const tail = raw === null ? DEFAULT_TAIL : /^\d{1,3}$/.test(raw) ? Number(raw) : 0;
        if (tail < 1 || tail > MAX_TAIL) return failR(400, "INVALID_PARAM", `tail must be 1-${MAX_TAIL}`);
        return reply(200, { ok: true, data: await podman.podLogs(pid, tail) });
      }
      if (route.length === 3 && ACTIONS.has(paction)) {
        if (method !== "POST") return failR(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "POST" });
        const r = await podman.podAct(pid, paction as ContainerAction);
        log.info(`pod ${pid.slice(0, 12)} ${paction} changed=${r.changed}`);
        return reply(200, { ok: true, data: { action: paction, ...r } });
      }
      return failR(404, "NOT_FOUND", "Not found");
    }

    if (route[0] === "quadlet") {
      if (!deps.systemd) return failR(403, "SYSTEMD_DISABLED", "Controlling Quadlet containers through systemd is switched off on this host (SYSTEMD_CONTROL)");
      if (route.length === 1) {
        if (method !== "GET") return failR(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "GET" });
        return reply(200, { ok: true, data: await deps.systemd.list() });
      }
      const unit = route[1] ?? "";
      const qaction = route[2] ?? "";
      if (route.length === 3 && ["start", "stop", "restart"].includes(qaction)) {
        if (method !== "POST") return failR(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "POST" });
        if (!UNIT_RE.test(unit)) return failR(400, "INVALID_PARAM", "Invalid unit name");
        const r = await deps.systemd.act(unit, qaction as QuadletAction);
        log.info(`quadlet unit ${unit} ${qaction} changed=${r.changed} state=${r.activeState}`);
        return reply(200, { ok: true, data: { action: qaction, ...r } });
      }
      return failR(404, "NOT_FOUND", "Not found");
    }

    if (route[0] === "containers") {
      if (route.length === 1) {
        if (method === "POST") {
          const parsed = parseCreateRequest(body);
          if (!parsed.ok) return failR(400, "INVALID_PARAM", parsed.message);
          const r = await podman.createContainer(parsed.req);
          // what was created, never the environment values (they often hold passwords)
          log.info(`container ${r.name} created from ${parsed.req.image} (${r.id.slice(0, 12)})`);
          return reply(201, { ok: true, data: r });
        }
        if (method !== "GET") return failR(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "GET, POST" });
        return reply(200, { ok: true, data: await podman.list() });
      }
      const id = route[1] ?? "";
      if (!isValidContainerId(id)) return failR(400, "INVALID_ID", "Invalid container id");

      if (route.length === 2) {
        if (method === "DELETE") {
          const r = await podman.deleteContainer(id);
          log.info(`container ${r.name} deleted (${r.id.slice(0, 12)})`);
          return reply(200, { ok: true, data: r });
        }
        if (method !== "GET") return failR(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "GET, DELETE" });
        return reply(200, { ok: true, data: await podman.inspect(id) });
      }
      const action = route[2] ?? "";
      if (route.length === 3 && action === "exec") {
        if (method !== "POST") return failR(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "POST" });
        if (deps.exec?.enabled !== true) return failR(403, "EXEC_DISABLED", "Running commands is switched off on this host (EXEC_ENABLED)");
        const parsed = parseExecRequest(body);
        if (!parsed.ok) return failR(400, "INVALID_PARAM", parsed.message);
        const allow = deps.exec.allow;
        if (allow.length > 0 && !allow.includes(parsed.req.cmd[0]!)) return failR(403, "EXEC_NOT_ALLOWED", `The program is not in the allowed list (EXEC_ALLOW)`);
        const r = await podman.exec(id, parsed.req);
        // what ran and how it ended, never the output (it may hold secrets)
        log.info(`exec in ${id.slice(0, 12)}: ${parsed.req.cmd.join(" ").slice(0, 200)} exit=${r.exitCode ?? "-"}${r.timedOut ? " timeout" : ""}`);
        return reply(200, { ok: true, data: r });
      }
      if (route.length === 3 && action === "config") {
        if (method !== "GET") return failR(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "GET" });
        return reply(200, { ok: true, data: await podman.containerConfig(id) });
      }
      if (route.length === 3 && action === "logs") {
        if (method !== "GET") return failR(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "GET" });
        const raw = query.get("tail");
        const tail = raw === null ? DEFAULT_TAIL : /^\d{1,3}$/.test(raw) ? Number(raw) : 0;
        if (tail < 1 || tail > MAX_TAIL) return failR(400, "INVALID_PARAM", `tail must be 1-${MAX_TAIL}`);
        return reply(200, { ok: true, data: { tail, lines: await podman.logs(id, tail) } });
      }
      if (route.length === 3 && ACTIONS.has(action)) {
        if (method !== "POST") return failR(405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "POST" });
        const r = await podman.act(id, action as ContainerAction);
        log.info(`container ${id.slice(0, 12)} ${action} changed=${r.changed}`);
        return reply(200, { ok: true, data: { action, ...r } });
      }
    }
    return failR(404, "NOT_FOUND", "Not found");

    } catch (e) {
      // which request failed and why (path without query; Podman's own message, already shortened)
      const where = `${method || "?"} ${pathname.slice(0, 120)}`;
      if (e instanceof PodmanError) {
        const up = e.upstreamStatus ? ` (Podman HTTP ${e.upstreamStatus})` : "";
        // a host without cgroup v2 answers every statistics request the same way: say so once, not every 30 seconds
        if (e.code !== "STATS_UNAVAILABLE" || !statsUnavailableLogged) log.error(`podman error ${e.code} on ${where}${up}: ${e.message}`.slice(0, 500));
        if (e.code === "STATS_UNAVAILABLE") statsUnavailableLogged = true;
        return failR(statusFor(e), e.code, e.message);
      }
      log.error(`internal error on ${where}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500));
      return failR(500, "INTERNAL", "Internal error");
    }
  };
}
