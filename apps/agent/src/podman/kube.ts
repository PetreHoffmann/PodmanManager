/**
 * Importing a Kubernetes YAML file (`podman kube play`). The text is read by the agent's own parser and every
 * document is checked against a short list of allowed fields; what Podman receives is a clean document built from
 * the checked values, never the original text. Risky options (privileged, host namespaces, host paths, added
 * capabilities, annotations, secrets, config maps) cannot be expressed, so the same limits apply as when a container
 * is created in the master.
 */
import { IMAGE_RE } from "./create.js";
import { parseYamlDocuments, YamlError, type YamlValue } from "./yaml.js";

export const MAX_KUBE_BYTES = 128 * 1024;
const MAX_PODS = 5, MAX_CONTAINERS = 10, MAX_PORTS = 20, MAX_ENV = 50, MAX_MOUNTS = 20, MAX_VOLUMES = 20, MAX_ARGS = 20, MAX_LABELS = 20;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const RES_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const PATH_RE = /^\/[A-Za-z0-9_.\-/]{0,254}$/;
const LABEL_KEY_RE = /^([A-Za-z0-9.-]{1,253}\/)?[A-Za-z0-9]([A-Za-z0-9_.-]{0,61}[A-Za-z0-9])?$/;
const LABEL_VAL_RE = /^([A-Za-z0-9]([A-Za-z0-9_.-]{0,61}[A-Za-z0-9])?)?$/;
const MEM_RE = /^[1-9]\d{0,9}(Ki|Mi|Gi|Ti|K|M|G|T)?$/;
const CPU_RE = /^([1-9]\d{0,3}|\d{1,4}m|\d{1,2}\.\d{1,3})$/;
const FORBIDDEN_DEST = ["/proc", "/sys", "/dev"];

type Rec = { [key: string]: YamlValue };
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";

class KubeError extends Error {}
const bad = (msg: string): never => {
  throw new KubeError(msg);
};

function onlyKeys(o: Rec, allowed: string[], where: string, ignored: string[] = []): void {
  for (const k of Object.keys(o)) {
    if (allowed.includes(k) || ignored.includes(k)) continue;
    bad(`${where}: field "${k.slice(0, 40)}" is not supported`);
  }
}

function recOf(v: YamlValue | undefined, where: string): Rec {
  if (v === undefined || v === null) return Object.create(null) as Rec;
  if (!isRec(v)) return bad(`${where} must be a mapping`);
  return v;
}

function listOf(v: YamlValue | undefined, where: string, max: number): YamlValue[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) return bad(`${where} must be a list`);
  if (v.length > max) bad(`${where}: at most ${max} entries`);
  return v;
}

function strList(v: YamlValue | undefined, where: string): string[] {
  return listOf(v, where, MAX_ARGS).map((x) => {
    if (!isStr(x) || x.length > 4096 || x.includes("\0")) return bad(`${where}: every entry must be a text (put numbers in quotes)`);
    return x;
  });
}

function intIn(v: YamlValue | undefined, min: number, max: number, where: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) return bad(`${where} must be a number from ${min} to ${max}`);
  return v;
}

function flag(v: YamlValue | undefined, where: string): boolean {
  if (typeof v !== "boolean") return bad(`${where} must be true or false`);
  return v;
}

function labels(v: YamlValue | undefined, where: string): Record<string, string> | undefined {
  if (v === undefined || v === null) return undefined;
  const o = recOf(v, where);
  const keys = Object.keys(o);
  if (keys.length > MAX_LABELS) bad(`${where}: at most ${MAX_LABELS} labels`);
  const out: Record<string, string> = {};
  for (const k of keys) {
    const val = o[k];
    const sv = typeof val === "number" || typeof val === "boolean" ? String(val) : val;
    if (!LABEL_KEY_RE.test(k) || !isStr(sv) || !LABEL_VAL_RE.test(sv)) bad(`${where}: invalid label "${k.slice(0, 40)}"`);
    out[k] = sv as string;
  }
  return keys.length ? out : undefined;
}

interface Meta { name?: string; labels?: Record<string, string> }

function metadata(v: YamlValue | undefined, where: string, nameRequired: boolean): Meta {
  const m = recOf(v, where);
  onlyKeys(m, ["name", "labels"], where, ["creationTimestamp", "namespace", "generateName"]);
  if (m.namespace !== undefined && m.namespace !== "default") bad(`${where}: only the namespace "default" is supported`);
  if (m.annotations !== undefined) bad(`${where}: annotations are not supported`);
  let name: string | undefined;
  if (m.name !== undefined) {
    if (!isStr(m.name) || !NAME_RE.test(m.name)) bad(`${where}: invalid name (A-Z a-z 0-9 . _ -, max 64, must start with a letter or digit)`);
    name = m.name as string;
  } else if (nameRequired) bad(`${where}: name is missing`);
  return { name, labels: labels(m.labels, `${where}.labels`) };
}

function memory(v: YamlValue | undefined, where: string): string {
  const s = typeof v === "number" && Number.isInteger(v) ? String(v) : v;
  if (!isStr(s) || !MEM_RE.test(s)) return bad(`${where} must look like 512Mi or 1Gi`);
  return s;
}

function cpu(v: YamlValue | undefined, where: string): string {
  const s = typeof v === "number" ? String(v) : v;
  if (!isStr(s) || !CPU_RE.test(s)) return bad(`${where} must look like 500m or 1`);
  return s;
}

function resources(v: YamlValue | undefined, where: string): Rec | undefined {
  if (v === undefined || v === null) return undefined;
  const r = recOf(v, where);
  onlyKeys(r, ["limits", "requests"], where);
  const out: Rec = {};
  for (const kind of ["limits", "requests"] as const) {
    if (r[kind] === undefined || r[kind] === null) continue;
    const o = recOf(r[kind], `${where}.${kind}`);
    onlyKeys(o, ["memory", "cpu"], `${where}.${kind}`);
    const res: Rec = {};
    if (o.memory !== undefined) res.memory = memory(o.memory, `${where}.${kind}.memory`);
    if (o.cpu !== undefined) res.cpu = cpu(o.cpu, `${where}.${kind}.cpu`);
    if (Object.keys(res).length) out[kind] = res;
  }
  return Object.keys(out).length ? out : undefined;
}

function securityContext(v: YamlValue | undefined, where: string): Rec | undefined {
  if (v === undefined || v === null) return undefined;
  const s = recOf(v, where);
  onlyKeys(s, ["capabilities", "privileged", "allowPrivilegeEscalation", "readOnlyRootFilesystem", "runAsNonRoot", "runAsUser", "runAsGroup"], where);
  const out: Rec = {};
  if (s.privileged !== undefined) {
    if (flag(s.privileged, `${where}.privileged`)) bad(`${where}: privileged containers are not allowed`);
  }
  if (s.allowPrivilegeEscalation !== undefined) out.allowPrivilegeEscalation = flag(s.allowPrivilegeEscalation, `${where}.allowPrivilegeEscalation`);
  if (s.readOnlyRootFilesystem !== undefined) out.readOnlyRootFilesystem = flag(s.readOnlyRootFilesystem, `${where}.readOnlyRootFilesystem`);
  if (s.runAsNonRoot !== undefined) out.runAsNonRoot = flag(s.runAsNonRoot, `${where}.runAsNonRoot`);
  if (s.runAsUser !== undefined) out.runAsUser = intIn(s.runAsUser, 0, 4_294_967_294, `${where}.runAsUser`);
  if (s.runAsGroup !== undefined) out.runAsGroup = intIn(s.runAsGroup, 0, 4_294_967_294, `${where}.runAsGroup`);
  if (s.capabilities !== undefined && s.capabilities !== null) {
    const c = recOf(s.capabilities, `${where}.capabilities`);
    if (c.add !== undefined) bad(`${where}: adding capabilities is not allowed`);
    onlyKeys(c, ["drop"], `${where}.capabilities`);
    const drop = listOf(c.drop, `${where}.capabilities.drop`, 40).map((x) => {
      if (!isStr(x) || !/^[A-Z_]{2,40}$/.test(x)) return bad(`${where}.capabilities.drop: invalid capability name`);
      return x;
    });
    if (drop.length) out.capabilities = { drop };
  }
  return Object.keys(out).length ? out : undefined;
}

interface ContainerSummary { name: string; ports: number[] }

function container(v: YamlValue, where: string, volumeNames: Set<string>, usedHostPorts: Set<string>): { doc: Rec; info: ContainerSummary } {
  const c = recOf(v, where);
  onlyKeys(c, ["name", "image", "command", "args", "env", "ports", "volumeMounts", "resources", "workingDir", "stdin", "tty", "imagePullPolicy", "securityContext"], where);
  if (!isStr(c.name) || !RES_RE.test(c.name)) bad(`${where}: invalid container name`);
  if (!isStr(c.image) || !IMAGE_RE.test(c.image)) bad(`${where}: invalid image name`);
  const doc: Rec = { name: c.name as string, image: c.image as string };
  if (c.command !== undefined) doc.command = strList(c.command, `${where}.command`);
  if (c.args !== undefined) doc.args = strList(c.args, `${where}.args`);
  if (c.workingDir !== undefined) {
    if (!isStr(c.workingDir) || !PATH_RE.test(c.workingDir) || c.workingDir.split("/").includes("..")) bad(`${where}: invalid workingDir`);
    doc.workingDir = c.workingDir as string;
  }
  if (c.stdin !== undefined) doc.stdin = flag(c.stdin, `${where}.stdin`);
  if (c.tty !== undefined) doc.tty = flag(c.tty, `${where}.tty`);
  if (c.imagePullPolicy !== undefined) {
    if (!isStr(c.imagePullPolicy) || !["Always", "IfNotPresent", "Never"].includes(c.imagePullPolicy)) bad(`${where}: imagePullPolicy must be Always, IfNotPresent or Never`);
    doc.imagePullPolicy = c.imagePullPolicy as string;
  }

  const env = listOf(c.env, `${where}.env`, MAX_ENV).map((e, i) => {
    const o = recOf(e, `${where}.env[${i}]`);
    if (o.valueFrom !== undefined) bad(`${where}.env[${i}]: valueFrom (secrets, config maps, fields) is not supported`);
    onlyKeys(o, ["name", "value"], `${where}.env[${i}]`);
    if (!isStr(o.name) || !ENV_KEY_RE.test(o.name)) return bad(`${where}.env[${i}]: invalid variable name`);
    const val = o.value === undefined || o.value === null ? "" : o.value;
    if (!isStr(val) || val.length > 4096 || val.includes("\0")) return bad(`${where}.env[${i}]: the value of ${o.name} must be a text of at most 4096 characters (put numbers in quotes)`);
    return { name: o.name, value: val };
  });
  if (new Set(env.map((e) => e.name)).size !== env.length) bad(`${where}.env: a variable is set twice`);
  if (env.length) doc.env = env;

  const ports: number[] = [];
  const portDocs = listOf(c.ports, `${where}.ports`, MAX_PORTS).map((p, i) => {
    const o = recOf(p, `${where}.ports[${i}]`);
    onlyKeys(o, ["containerPort", "hostPort", "protocol", "name"], `${where}.ports[${i}]`);
    const out: Rec = { containerPort: intIn(o.containerPort, 1, 65535, `${where}.ports[${i}].containerPort`) };
    const protocol = o.protocol === undefined ? "TCP" : o.protocol;
    if (protocol !== "TCP" && protocol !== "UDP") bad(`${where}.ports[${i}]: protocol must be TCP or UDP`);
    out.protocol = protocol as string;
    if (o.name !== undefined) {
      if (!isStr(o.name) || !/^[a-z0-9][a-z0-9-]{0,14}$/.test(o.name)) bad(`${where}.ports[${i}]: invalid port name`);
      out.name = o.name as string;
    }
    if (o.hostPort !== undefined) {
      const hp = intIn(o.hostPort, 1, 65535, `${where}.ports[${i}].hostPort`);
      const key = `${protocol}/${hp}`;
      if (usedHostPorts.has(key)) bad(`host port ${hp}/${String(protocol).toLowerCase()} is used twice`);
      usedHostPorts.add(key);
      out.hostPort = hp;
      ports.push(hp);
    }
    return out;
  });
  if (portDocs.length) doc.ports = portDocs;

  const dest = new Set<string>();
  const mounts = listOf(c.volumeMounts, `${where}.volumeMounts`, MAX_MOUNTS).map((m, i) => {
    const o = recOf(m, `${where}.volumeMounts[${i}]`);
    onlyKeys(o, ["name", "mountPath", "readOnly"], `${where}.volumeMounts[${i}]`);
    if (!isStr(o.name) || !volumeNames.has(o.name)) return bad(`${where}.volumeMounts[${i}]: the volume "${String(o.name).slice(0, 40)}" is not defined under volumes`);
    const p = o.mountPath;
    if (!isStr(p) || !PATH_RE.test(p) || p === "/" || p.split("/").includes("..")) return bad(`${where}.volumeMounts[${i}]: invalid mountPath`);
    if (FORBIDDEN_DEST.some((d) => p === d || p.startsWith(`${d}/`))) return bad(`${where}.volumeMounts[${i}]: the path ${p} is not allowed`);
    if (dest.has(p)) return bad(`${where}.volumeMounts: the path ${p} is used twice`);
    dest.add(p);
    const out: Rec = { name: o.name, mountPath: p };
    if (o.readOnly !== undefined) out.readOnly = flag(o.readOnly, `${where}.volumeMounts[${i}].readOnly`);
    return out;
  });
  if (mounts.length) doc.volumeMounts = mounts;

  const res = resources(c.resources, `${where}.resources`);
  if (res) doc.resources = res;
  const sc = securityContext(c.securityContext, `${where}.securityContext`);
  if (sc) doc.securityContext = sc;
  return { doc, info: { name: doc.name as string, ports } };
}

interface PodSummary { kind: "Pod" | "Deployment"; name: string; containers: string[]; ports: number[]; replicas: number }

function podSpec(v: YamlValue | undefined, where: string, usedHostPorts: Set<string>): { spec: Rec; containers: string[]; ports: number[] } {
  const s = recOf(v, where);
  onlyKeys(s, ["containers", "volumes", "restartPolicy", "hostname", "hostNetwork", "hostPID", "hostIPC", "hostUsers", "terminationGracePeriodSeconds", "enableServiceLinks"], where);
  if (s.initContainers !== undefined) bad(`${where}: initContainers are not supported`);
  for (const k of ["hostNetwork", "hostPID", "hostIPC"] as const) {
    if (s[k] !== undefined && flag(s[k], `${where}.${k}`)) bad(`${where}: ${k} is not allowed`);
  }
  if (s.hostUsers !== undefined && !flag(s.hostUsers, `${where}.hostUsers`)) bad(`${where}: hostUsers: false is not supported`);

  const volumes: Rec[] = [];
  const volumeNames = new Set<string>();
  for (const [i, vol] of listOf(s.volumes, `${where}.volumes`, MAX_VOLUMES).entries()) {
    const o = recOf(vol, `${where}.volumes[${i}]`);
    for (const k of Object.keys(o)) {
      if (k === "hostPath") bad(`${where}.volumes[${i}]: hostPath volumes are not allowed, use a named volume (persistentVolumeClaim)`);
      if (!["name", "persistentVolumeClaim", "emptyDir"].includes(k)) bad(`${where}.volumes[${i}]: only named volumes (persistentVolumeClaim) and emptyDir are supported, not "${k.slice(0, 40)}"`);
    }
    if (!isStr(o.name) || !RES_RE.test(o.name)) bad(`${where}.volumes[${i}]: invalid volume name`);
    const name = o.name as string;
    if (volumeNames.has(name)) bad(`${where}.volumes: "${name}" is defined twice`);
    if (o.persistentVolumeClaim !== undefined) {
      const pvc = recOf(o.persistentVolumeClaim, `${where}.volumes[${i}].persistentVolumeClaim`);
      onlyKeys(pvc, ["claimName", "readOnly"], `${where}.volumes[${i}].persistentVolumeClaim`);
      if (!isStr(pvc.claimName) || !RES_RE.test(pvc.claimName)) bad(`${where}.volumes[${i}]: invalid claimName`);
      const claim: Rec = { claimName: pvc.claimName as string };
      if (pvc.readOnly !== undefined) claim.readOnly = flag(pvc.readOnly, `${where}.volumes[${i}].readOnly`);
      volumes.push({ name, persistentVolumeClaim: claim });
    } else if (o.emptyDir !== undefined) {
      const ed = recOf(o.emptyDir, `${where}.volumes[${i}].emptyDir`);
      onlyKeys(ed, [], `${where}.volumes[${i}].emptyDir`);
      volumes.push({ name, emptyDir: {} });
    } else bad(`${where}.volumes[${i}]: the volume needs a persistentVolumeClaim or emptyDir`);
    volumeNames.add(name);
  }

  const list = listOf(s.containers, `${where}.containers`, MAX_CONTAINERS);
  if (list.length === 0) bad(`${where}: at least one container is needed`);
  const names = new Set<string>();
  const containers: Rec[] = [];
  const ports: number[] = [];
  list.forEach((c, i) => {
    const r = container(c, `${where}.containers[${i}]`, volumeNames, usedHostPorts);
    if (names.has(r.info.name)) bad(`${where}.containers: the name "${r.info.name}" is used twice`);
    names.add(r.info.name);
    containers.push(r.doc);
    ports.push(...r.info.ports);
  });

  const spec: Rec = { containers };
  if (volumes.length) spec.volumes = volumes;
  if (s.restartPolicy !== undefined) {
    if (!isStr(s.restartPolicy) || !["Always", "OnFailure", "Never"].includes(s.restartPolicy)) bad(`${where}: restartPolicy must be Always, OnFailure or Never`);
    spec.restartPolicy = s.restartPolicy as string;
  }
  if (s.hostname !== undefined) {
    if (!isStr(s.hostname) || !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(s.hostname)) bad(`${where}: invalid hostname`);
    spec.hostname = s.hostname as string;
  }
  if (s.terminationGracePeriodSeconds !== undefined) spec.terminationGracePeriodSeconds = intIn(s.terminationGracePeriodSeconds, 0, 600, `${where}.terminationGracePeriodSeconds`);
  return { spec, containers: [...names], ports };
}

export interface KubePlan {
  docs: unknown[];
  pods: PodSummary[];
}

export type ParsedKube = { ok: true; plan: KubePlan } | { ok: false; message: string };

export function parseKubeYaml(text: unknown): ParsedKube {
  if (typeof text !== "string" || text.trim() === "") return { ok: false, message: "The YAML text is empty" };
  if (Buffer.byteLength(text, "utf8") > MAX_KUBE_BYTES) return { ok: false, message: `The YAML text is larger than ${MAX_KUBE_BYTES / 1024} KiB` };
  try {
    const raw = parseYamlDocuments(text);
    if (raw.length === 0) return { ok: false, message: "The YAML text has no document" };
    const docs: unknown[] = [];
    const pods: PodSummary[] = [];
    const usedHostPorts = new Set<string>();
    const names = new Set<string>();
    raw.forEach((d, n) => {
      const where = raw.length > 1 ? `document ${n + 1}` : "document";
      if (!isRec(d)) return bad(`${where} must be a mapping`);
      const kind = d.kind;
      if (kind !== "Pod" && kind !== "Deployment") return bad(`${where}: kind "${String(kind).slice(0, 40)}" is not supported (only Pod and Deployment)`);
      onlyKeys(d, ["apiVersion", "kind", "metadata", "spec"], where, ["status"]);
      if (d.apiVersion !== (kind === "Pod" ? "v1" : "apps/v1")) bad(`${where}: apiVersion must be ${kind === "Pod" ? "v1" : "apps/v1"}`);
      const meta = metadata(d.metadata, `${where}.metadata`, true);
      if (names.has(`${kind}/${meta.name}`)) bad(`${where}: the name "${meta.name}" is used twice`);
      names.add(`${kind}/${meta.name}`);
      const metaDoc: Rec = { name: meta.name as string };
      if (meta.labels) metaDoc.labels = meta.labels;

      if (kind === "Pod") {
        const ps = podSpec(d.spec, `${where}.spec`, usedHostPorts);
        docs.push({ apiVersion: "v1", kind: "Pod", metadata: metaDoc, spec: ps.spec });
        pods.push({ kind: "Pod", name: meta.name as string, containers: ps.containers, ports: ps.ports, replicas: 1 });
        return;
      }
      const spec = recOf(d.spec, `${where}.spec`);
      onlyKeys(spec, ["replicas", "selector", "template"], `${where}.spec`);
      const replicas = spec.replicas === undefined ? 1 : intIn(spec.replicas, 1, MAX_PODS, `${where}.spec.replicas`);
      const tpl = recOf(spec.template, `${where}.spec.template`);
      onlyKeys(tpl, ["metadata", "spec"], `${where}.spec.template`);
      const tmeta = metadata(tpl.metadata, `${where}.spec.template.metadata`, false);
      const ps = podSpec(tpl.spec, `${where}.spec.template.spec`, usedHostPorts);
      if (replicas > 1 && ps.ports.length) bad(`${where}: with more than one replica no host ports can be set`);
      const selector = recOf(spec.selector, `${where}.spec.selector`);
      onlyKeys(selector, ["matchLabels"], `${where}.spec.selector`);
      const match = labels(selector.matchLabels, `${where}.spec.selector.matchLabels`) ?? tmeta.labels ?? { app: meta.name as string };
      const tplLabels = tmeta.labels ?? match;
      docs.push({
        apiVersion: "apps/v1", kind: "Deployment", metadata: metaDoc,
        spec: { replicas, selector: { matchLabels: match }, template: { metadata: { labels: tplLabels }, spec: ps.spec } },
      });
      pods.push({ kind: "Deployment", name: meta.name as string, containers: ps.containers, ports: ps.ports, replicas });
    });
    const total = pods.reduce((n, p) => n + p.replicas, 0);
    if (total > MAX_PODS) return { ok: false, message: `At most ${MAX_PODS} pods can be imported at once` };
    return { ok: true, plan: { docs, pods } };
  } catch (e) {
    if (e instanceof KubeError || e instanceof YamlError) return { ok: false, message: e.message.slice(0, 300) };
    throw e;
  }
}

/** The text sent to Podman: the checked documents as JSON (valid YAML), one per document. */
export function kubeBody(plan: KubePlan): string {
  return plan.docs.map((d) => JSON.stringify(d)).join("\n---\n") + "\n";
}
