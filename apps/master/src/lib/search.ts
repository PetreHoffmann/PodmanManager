import type { ContainerInfo, ImageInfo, NetworkInfo, PodInfo, VolumeInfo } from "../../../../shared/types/index.js";
import { fetchAllContainers, fetchAllImages, fetchAllNetworks, fetchAllPods, fetchAllVolumes, listAgents, type AgentRow } from "./agents";
import { allowedAgentIds } from "./groups";
import { hiddenPatternsFor, isHidden } from "./hidden";
import type { SessionInfo } from "./session-types";

export type HitKind = "host" | "container" | "pod" | "image" | "network" | "volume";
export const HIT_KINDS: HitKind[] = ["host", "container", "pod", "image", "network", "volume"];

export interface Hit {
  kind: HitKind;
  agentId: number;
  host: string;
  title: string;
  sub: string;
  href: string;
}

export const MIN_QUERY = 2;
export const MAX_QUERY = 100;

type Agent = Pick<AgentRow, "id" | "agent_id" | "hostname" | "address">;
export interface SearchData {
  hosts: Agent[];
  containers: { agent: Agent; items: ContainerInfo[] }[];
  pods: { agent: Agent; items: PodInfo[] }[];
  images: { agent: Agent; items: ImageInfo[] }[];
  networks: { agent: Agent; items: NetworkInfo[] }[];
  volumes: { agent: Agent; items: VolumeInfo[] }[];
}

export const normalizeQuery = (q: string | undefined): string => (q ?? "").trim().slice(0, MAX_QUERY);

/** Pure matching over already fetched data: case-insensitive substring over name, image, id (and a few visible fields). */
export function buildHits(query: string, d: SearchData): Hit[] {
  const q = query.toLowerCase();
  const has = (...v: (string | null | undefined)[]) => v.some((x) => !!x && x.toLowerCase().includes(q));
  const out: Hit[] = [];
  for (const a of d.hosts) {
    if (has(a.agent_id, a.hostname, a.address)) out.push({ kind: "host", agentId: a.id, host: a.hostname, title: a.hostname, sub: `${a.agent_id} · ${a.address}`, href: `/containers?host=${a.id}` });
  }
  for (const { agent, items } of d.containers) {
    for (const c of items) {
      if (has(c.name, c.image, c.id, c.podName)) out.push({ kind: "container", agentId: agent.id, host: agent.hostname, title: c.name || c.id.slice(0, 12), sub: [c.image, c.state].filter(Boolean).join(" · "), href: `/containers/${agent.id}/${c.id}` });
    }
  }
  for (const { agent, items } of d.pods) {
    for (const p of items) {
      if (has(p.name, p.id, ...p.containers.map((c) => c.name))) out.push({ kind: "pod", agentId: agent.id, host: agent.hostname, title: p.name || p.id.slice(0, 12), sub: p.status, href: `/pods/${agent.id}/${p.id}` });
    }
  }
  for (const { agent, items } of d.images) {
    for (const img of items) {
      const names = img.tags.length > 0 ? img.tags : [null];
      for (const tag of names) {
        if (has(tag, img.id)) out.push({ kind: "image", agentId: agent.id, host: agent.hostname, title: tag ?? `<dangling> ${img.id.slice(0, 12)}`, sub: img.id.slice(0, 12), href: `/resources?tab=images&host=${agent.id}&q=${encodeURIComponent(tag ?? img.id.slice(0, 12))}` });
      }
    }
  }
  for (const { agent, items } of d.networks) {
    for (const n of items) {
      if (has(n.name, n.id, ...n.subnets)) out.push({ kind: "network", agentId: agent.id, host: agent.hostname, title: n.name, sub: [n.driver, ...n.subnets].join(" · "), href: `/resources?tab=networks&host=${agent.id}&q=${encodeURIComponent(n.name)}` });
    }
  }
  for (const { agent, items } of d.volumes) {
    for (const v of items) {
      if (has(v.name)) out.push({ kind: "volume", agentId: agent.id, host: agent.hostname, title: v.name, sub: v.driver, href: `/resources?tab=volumes&host=${agent.id}&q=${encodeURIComponent(v.name)}` });
    }
  }
  return out;
}

export interface SearchResult { hits: Hit[]; unreachable: string[] }

/** Live search over every host the session may see; hidden containers/pods never show up for restricted users. */
export async function runSearch(query: string, session: SessionInfo): Promise<SearchResult> {
  const allowed = allowedAgentIds(session);
  const hidden = hiddenPatternsFor(session);
  const [c, p, i, n, v] = await Promise.all([
    fetchAllContainers(undefined, allowed, hidden),
    fetchAllPods(undefined, allowed, hidden),
    fetchAllImages(undefined, allowed),
    fetchAllNetworks(undefined, allowed),
    fetchAllVolumes(undefined, allowed),
  ]);
  const ok = <T>(l: { agent: AgentRow; result: { ok: boolean; data?: T[] } | { ok: false } }[]) =>
    l.flatMap((h) => (h.result.ok && "data" in h.result && h.result.data ? [{ agent: h.agent, items: h.result.data }] : []));
  const data: SearchData = {
    hosts: listAgents().filter((a) => allowed === null || allowed.has(a.id)),
    containers: ok<ContainerInfo>(c),
    pods: ok<PodInfo>(p),
    images: ok<ImageInfo>(i),
    networks: ok<NetworkInfo>(n).map((x) => ({ agent: x.agent, items: x.items.map((net) => ({ ...net, containers: net.containers.filter((name) => !isHidden(name, hidden)) })) })),
    volumes: ok<VolumeInfo>(v),
  };
  const unreachable = c.filter((h) => h.agent.enabled && !h.result.ok).map((h) => h.agent.hostname);
  return { hits: buildHits(query, data), unreachable };
}
