import type { ContainerConfig } from "@agent/podman/config";
import type { QuadletUnit } from "@agent/systemd/quadlet";
import type { KubePlayResult, CreateContainerResult, CreatePodResult, DeleteContainerResult, DeletePodResult, ExecResult, StatsReport, ImageDeleteResult, ImageInfo, ImagePruneResult, NetworkInfo, RemoveResult, VolumeInfo, UpdateInfo, StorageInfo, PodLogs, PodActionResult, PodInfo, ActionResult, ApiResponse, ContainerAction, ContainerInfo, ContainerLogs, AppLogs, HealthInfo } from "../../../../shared/types/index.js";
import { getConfig } from "./config";
import { localCall } from "./local-host";
import { CONTAINER_ID_RE } from "./validate";

export interface AgentTarget {
  address: string;
  port: number;
  token: string;
  /** the master's own host: answered in-process (lib/local-host.ts), no network */
  local?: boolean;
}

export type CallResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; message: string; unreachable: boolean };

async function call<T>(t: AgentTarget, method: "GET" | "POST" | "DELETE", path: string, timeoutSec: number, jsonBody?: unknown): Promise<CallResult<T>> {
  if (t.local) return localCall<T>(method, path, jsonBody);
  try {
    const res = await fetch(`http://${t.address}:${t.port}${path}`, {
      method,
      headers: { Authorization: `Bearer ${t.token}`, Accept: "application/json", ...(jsonBody !== undefined ? { "Content-Type": "application/json" } : {}) },
      ...(jsonBody !== undefined ? { body: JSON.stringify(jsonBody) } : {}),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutSec * 1000),
    });
    let body: ApiResponse<T> | null = null;
    try {
      body = (await res.json()) as ApiResponse<T>;
    } catch {
      /* non-JSON */
    }
    if (body && typeof body === "object" && "ok" in body) {
      if (body.ok) return { ok: true, data: body.data };
      const code = String(body.error?.code ?? "AGENT_ERROR");
      return { ok: false, code, message: String(body.error?.message ?? "Agent error"), unreachable: res.status === 401 || res.status === 429 };
    }
    return { ok: false, code: "BAD_RESPONSE", message: `Unexpected response (HTTP ${res.status})`, unreachable: true };
  } catch (e) {
    const timeout = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    // Low-level cause (ECONNREFUSED, ENOTFOUND, EHOSTUNREACH, ...) helps to tell DNS, firewall and port problems apart.
    const cause = (e as { cause?: { code?: unknown } })?.cause?.code;
    return {
      ok: false,
      code: timeout ? "TIMEOUT" : "UNREACHABLE",
      message: timeout ? "Agent did not respond in time" : typeof cause === "string" && /^[A-Z0-9_]{3,40}$/.test(cause) ? cause : "Agent not reachable",
      unreachable: true,
    };
  }
}

const cfg = () => getConfig();

export const agentHealth = (t: AgentTarget) => call<HealthInfo>(t, "GET", "/api/v1/health", cfg().agentTimeoutSec);
export const agentList = (t: AgentTarget) => call<ContainerInfo[]>(t, "GET", "/api/v1/containers", cfg().agentTimeoutSec);

/** Removes a stopped container that systemd does not manage (the agent checks that again; volumes stay). */
export function agentContainerDelete(t: AgentTarget, id: string) {
  if (!CONTAINER_ID_RE.test(id)) return Promise.resolve<CallResult<DeleteContainerResult>>({ ok: false, code: "INVALID_ID", message: "Invalid container id", unreachable: false });
  return call<DeleteContainerResult>(t, "DELETE", `/api/v1/containers/${id}`, cfg().actionTimeoutSec);
}
/** Removes a stopped pod that systemd does not manage, with its infra container and all its containers (the agent checks that again; volumes stay). */
export function agentPodDelete(t: AgentTarget, id: string) {
  if (!CONTAINER_ID_RE.test(id)) return Promise.resolve<CallResult<DeletePodResult>>({ ok: false, code: "INVALID_ID", message: "Invalid pod id", unreachable: false });
  return call<DeletePodResult>(t, "DELETE", `/api/v1/pods/${id}`, cfg().actionTimeoutSec);
}
/** Quadlet container units of the host (needs SYSTEMD_CONTROL on the agent; otherwise 403, older agents 404). */
export const agentQuadlet = (t: AgentTarget) => call<QuadletUnit[]>(t, "GET", "/api/v1/quadlet", cfg().agentTimeoutSec);
/** Starts, stops or restarts a Quadlet unit through systemd. */
export const agentQuadletAction = (t: AgentTarget, unit: string, action: ContainerAction) => call<{ action: string; unit: string; activeState: string; changed: boolean; pending?: boolean }>(t, "POST", `/api/v1/quadlet/${encodeURIComponent(unit)}/${action}`, cfg().actionTimeoutSec);
/** Runs one command in a container (needs EXEC_ENABLED on the agent); the agent validates the request again and limits time and output. */
export const agentExec = (t: AgentTarget, id: string, request: unknown) => call<ExecResult>(t, "POST", `/api/v1/containers/${id}/exec`, 90, request);
/** Settings of a container as the create form knows them (read-only); contains environment values, so administrators only. */
export const agentContainerConfig = (t: AgentTarget, id: string) => call<ContainerConfig>(t, "GET", `/api/v1/containers/${id}/config`, cfg().agentTimeoutSec);
export function agentInspect(t: AgentTarget, id: string) {
  if (!CONTAINER_ID_RE.test(id)) return Promise.resolve<CallResult<ContainerInfo>>({ ok: false, code: "INVALID_ID", message: "Invalid container id", unreachable: false });
  return call<ContainerInfo>(t, "GET", `/api/v1/containers/${id}`, cfg().agentTimeoutSec);
}

export function agentAction(t: AgentTarget, id: string, action: ContainerAction) {
  if (!CONTAINER_ID_RE.test(id)) return Promise.resolve<CallResult<ActionResult>>({ ok: false, code: "INVALID_ID", message: "Invalid container id", unreachable: false });
  return call<ActionResult>(t, "POST", `/api/v1/containers/${id}/${action}`, cfg().actionTimeoutSec);
}

export const LOG_TAIL = 150;

/** Last LOG_TAIL log lines of a container (read-only). */
export function agentLogs(t: AgentTarget, id: string) {
  if (!CONTAINER_ID_RE.test(id)) return Promise.resolve<CallResult<ContainerLogs>>({ ok: false, code: "INVALID_ID", message: "Invalid container id", unreachable: false });
  return call<ContainerLogs>(t, "GET", `/api/v1/containers/${id}/logs?tail=${LOG_TAIL}`, 15);
}

/** The agent's own recent log lines (read-only). */
export const agentAppLogs = (t: AgentTarget) => call<AppLogs>(t, "GET", `/api/v1/agent/logs?tail=${LOG_TAIL}`, 15);

export const agentPods = (t: AgentTarget) => call<PodInfo[]>(t, "GET", "/api/v1/pods", cfg().agentTimeoutSec);

export function agentPod(t: AgentTarget, id: string) {
  if (!CONTAINER_ID_RE.test(id)) return Promise.resolve<CallResult<PodInfo>>({ ok: false, code: "INVALID_ID", message: "Invalid pod id", unreachable: false });
  return call<PodInfo>(t, "GET", `/api/v1/pods/${id}`, cfg().agentTimeoutSec);
}

export function agentPodAction(t: AgentTarget, id: string, action: ContainerAction) {
  if (!CONTAINER_ID_RE.test(id)) return Promise.resolve<CallResult<PodActionResult>>({ ok: false, code: "INVALID_ID", message: "Invalid pod id", unreachable: false });
  return call<PodActionResult>(t, "POST", `/api/v1/pods/${id}/${action}`, cfg().actionTimeoutSec);
}

/** Merged last LOG_TAIL log lines of all containers of a pod (read-only). */
export function agentPodLogs(t: AgentTarget, id: string) {
  if (!CONTAINER_ID_RE.test(id)) return Promise.resolve<CallResult<PodLogs>>({ ok: false, code: "INVALID_ID", message: "Invalid pod id", unreachable: false });
  return call<PodLogs>(t, "GET", `/api/v1/pods/${id}/logs?tail=${LOG_TAIL}`, 20);
}

/** Disk space used by the agent's Podman storage (read-only; `podman system df` can take a while). */
export const agentStorage = (t: AgentTarget) => call<StorageInfo>(t, "GET", "/api/v1/system/storage", 40);

export const agentUpdateStart = (t: AgentTarget) => call<UpdateInfo>(t, "POST", "/api/v1/system/update", 20);
export const agentPeerInfo = (t: AgentTarget) => call<UpdateInfo>(t, "GET", "/api/v1/system/update-peer", 15);
export const agentPeerStart = (t: AgentTarget) => call<UpdateInfo>(t, "POST", "/api/v1/system/update-peer", 20);

export const agentImages = (t: AgentTarget) => call<ImageInfo[]>(t, "GET", "/api/v1/images", 40);
export function agentImageDelete(t: AgentTarget, id: string, tag: string | null) {
  if (!CONTAINER_ID_RE.test(id)) return Promise.resolve<CallResult<ImageDeleteResult>>({ ok: false, code: "INVALID_ID", message: "Invalid image id", unreachable: false });
  return call<ImageDeleteResult>(t, "DELETE", `/api/v1/images/${id}${tag ? `?tag=${encodeURIComponent(tag)}` : ""}`, 60);
}
export const agentImagePrune = (t: AgentTarget) => call<ImagePruneResult>(t, "POST", "/api/v1/images/prune", 130);
const RESOURCE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/;
const badName = <T,>() => Promise.resolve<CallResult<T>>({ ok: false, code: "INVALID_PARAM", message: "Invalid name", unreachable: false });
export const agentVolumes = (t: AgentTarget) => call<VolumeInfo[]>(t, "GET", "/api/v1/volumes", 40);
export const agentVolumeDelete = (t: AgentTarget, name: string) => (RESOURCE_NAME_RE.test(name) ? call<RemoveResult>(t, "DELETE", `/api/v1/volumes/${encodeURIComponent(name)}`, 60) : badName<RemoveResult>());
export const agentNetworks = (t: AgentTarget) => call<NetworkInfo[]>(t, "GET", "/api/v1/networks", 40);
export const agentNetworkDelete = (t: AgentTarget, name: string) => (RESOURCE_NAME_RE.test(name) ? call<RemoveResult>(t, "DELETE", `/api/v1/networks/${encodeURIComponent(name)}`, 60) : badName<RemoveResult>());
export const agentStats = (t: AgentTarget) => call<StatsReport>(t, "GET", "/api/v1/stats", 30);
export const agentSelfInfo = (t: AgentTarget) => call<UpdateInfo>(t, "GET", "/api/v1/system/update", 15);

/** Loads an image on the host (the host's Podman reaches the registry); can take minutes. */
export const agentImagePull = (t: AgentTarget, reference: string) => call<{ id: string }>(t, "POST", "/api/v1/images/pull", 330, { reference });
/** Creates and starts a container; `request` is validated by the agent again (see apps/agent/src/podman/create.ts). */
/** Creates an empty pod; `request` is validated by the agent again (see apps/agent/src/podman/create.ts). */
export const agentCreatePod = (t: AgentTarget, request: unknown) => call<CreatePodResult>(t, "POST", "/api/v1/pods", 60, request);
/** Plays Kubernetes YAML (pods and deployments); the agent checks the text strictly (see apps/agent/src/podman/kube.ts). Can take minutes (image pulls). */
export const agentKubePlay = (t: AgentTarget, yaml: string) => call<KubePlayResult>(t, "POST", "/api/v1/kube/play", 330, { yaml });
export const agentCreateContainer = (t: AgentTarget, request: unknown) => call<CreateContainerResult>(t, "POST", "/api/v1/containers", 90, request);
