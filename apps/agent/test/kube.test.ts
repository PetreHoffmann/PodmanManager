import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { kubeBody, parseKubeYaml } from "../src/podman/kube.js";
import { auth, jsonRes, startAgent, startFakePodman } from "./helpers.js";

const POD = `apiVersion: v1
kind: Pod
metadata:
  name: shop
  labels:
    app: shop
spec:
  restartPolicy: Never
  containers:
  - name: web
    image: docker.io/library/nginx:1.27
    ports:
    - containerPort: 80
      hostPort: 8080
      protocol: TCP
    env:
    - name: MODE
      value: "prod"
    volumeMounts:
    - name: data
      mountPath: /usr/share/nginx/html
    resources:
      limits:
        memory: 256Mi
    securityContext:
      capabilities:
        drop: [CAP_MKNOD]
  volumes:
  - name: data
    persistentVolumeClaim:
      claimName: shop-data
`;

const msg = (t: string) => {
  const r = parseKubeYaml(t);
  assert.equal(r.ok, false, t);
  return r.ok ? "" : r.message;
};
const withSpec = (extra: string, container = "") => `apiVersion: v1\nkind: Pod\nmetadata:\n  name: p\nspec:\n${extra}  containers:\n  - name: c\n    image: nginx\n${container}`;

describe("kube yaml check", () => {
  it("accepts a normal pod and builds a clean JSON document", () => {
    const r = parseKubeYaml(POD);
    assert.ok(r.ok);
    if (!r.ok) return;
    assert.deepEqual(r.plan.pods, [{ kind: "Pod", name: "shop", containers: ["web"], ports: [8080], replicas: 1 }]);
    const doc = JSON.parse(kubeBody(r.plan)) as { spec: { containers: { ports: unknown[]; resources: unknown }[]; volumes: unknown[] } };
    assert.deepEqual(doc.spec.containers[0]!.ports, [{ containerPort: 80, protocol: "TCP", hostPort: 8080 }]);
    assert.deepEqual(doc.spec.containers[0]!.resources, { limits: { memory: "256Mi" } });
    assert.deepEqual(doc.spec.volumes, [{ name: "data", persistentVolumeClaim: { claimName: "shop-data" } }]);
  });

  it("accepts a deployment and several documents (joined with ---)", () => {
    const r = parseKubeYaml(`apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  replicas: 2
  selector:
    matchLabels: {app: api}
  template:
    metadata:
      labels: {app: api}
    spec:
      containers:
      - {name: a, image: "nginx"}
---
${POD}`);
    assert.ok(r.ok);
    if (!r.ok) return;
    assert.deepEqual(r.plan.pods.map((p) => [p.kind, p.name, p.replicas]), [["Deployment", "api", 2], ["Pod", "shop", 1]]);
    assert.equal(kubeBody(r.plan).split("\n---\n").length, 2);
  });

  it("refuses what the create form cannot express", () => {
    assert.match(msg(withSpec("  hostNetwork: true\n")), /hostNetwork is not allowed/);
    assert.match(msg(withSpec("  hostPID: true\n")), /hostPID/);
    assert.match(msg(withSpec("", "    securityContext:\n      privileged: true\n")), /privileged/);
    assert.match(msg(withSpec("", "    securityContext:\n      capabilities:\n        add: [NET_ADMIN]\n")), /adding capabilities/);
    assert.match(msg(withSpec("  volumes:\n  - name: h\n    hostPath:\n      path: /etc\n")), /hostPath volumes are not allowed/);
    assert.match(msg(withSpec("  volumes:\n  - name: s\n    secret:\n      secretName: x\n")), /only named volumes/);
    assert.match(msg(withSpec("", "    env:\n    - name: A\n      valueFrom:\n        secretKeyRef: {name: s, key: k}\n")), /valueFrom/);
    assert.match(msg(withSpec("  initContainers: []\n")), /initContainers/);
    assert.match(msg(withSpec("", "    volumeMounts:\n    - name: nope\n      mountPath: /x\n")), /not defined under volumes/);
    assert.match(msg(withSpec("  volumes:\n  - name: v\n    emptyDir: {}\n", "    volumeMounts:\n    - name: v\n      mountPath: /proc/x\n")), /not allowed/);
    assert.match(msg("apiVersion: v1\nkind: Secret\nmetadata:\n  name: s\n"), /kind "Secret" is not supported/);
    assert.match(msg("apiVersion: v1\nkind: Pod\nmetadata:\n  name: p\n  annotations: {a: b}\nspec:\n  containers:\n  - {name: c, image: x}\n"), /annotations/);
    assert.match(msg(withSpec("", "    futureField: 1\n")), /"futureField" is not supported/);
    assert.match(msg(withSpec("", "    env:\n    - name: A\n      value: 1\n")), /put numbers in quotes/);
  });

  it("checks names, images, ports and limits", () => {
    assert.match(msg("apiVersion: v1\nkind: Pod\nmetadata:\n  name: \"bad name\"\nspec:\n  containers:\n  - {name: c, image: x}\n"), /invalid name/);
    assert.match(msg(withSpec("").replace("image: nginx", "image: \"nginx;rm\"")), /invalid image/);
    assert.match(msg(withSpec("", "    ports:\n    - containerPort: 70000\n")), /1 to 65535|from 1 to 65535/);
    assert.match(msg(withSpec("", "    ports:\n    - {containerPort: 80, hostPort: 80}\n    - {containerPort: 81, hostPort: 80}\n")), /used twice/);
    assert.match(msg(withSpec("", "    resources:\n      limits:\n        memory: lots\n")), /512Mi/);
    assert.match(msg(""), /empty/);
    assert.match(msg("a: 1\n"), /kind/);
    assert.match(msg("x".repeat(129 * 1024)), /larger than/);
  });

  it("limits the number of pods", () => {
    const docs = Array.from({ length: 6 }, (_, i) => POD.replace("name: shop", `name: s${i}`).replace("hostPort: 8080", `hostPort: ${9000 + i}`)).join("---\n");
    assert.match(msg(docs), /At most 5 pods/);
  });
});

describe("kube play route", () => {
  const POD_ID = "e".repeat(64);
  const run = async (opts: { existing?: string; playStatus?: number; containerErrors?: string[] }, f: (play: (body: unknown) => Promise<Response>, seen: string[], bodies: string[]) => Promise<void>) => {
    const seen: string[] = [], bodies: string[] = [];
    let created = false;
    const fake = await startFakePodman((req, res) => {
      const u = req.url ?? "";
      seen.push(`${req.method} ${u}`);
      if (u === "/libpod/pods/json") {
        const list: unknown[] = [];
        if (opts.existing) list.push({ Id: "f".repeat(64), Name: opts.existing, Status: "Running", Created: "2026-11-10T08:00:00Z", InfraId: "b".repeat(64), Labels: {}, Containers: [] });
        if (created) list.push({ Id: POD_ID, Name: "shop", Status: "Running", Created: "2026-11-10T08:00:00Z", InfraId: "b".repeat(64), Labels: {}, Containers: [] });
        return jsonRes(res, 200, list);
      }
      if (u === "/libpod/containers/json?all=true") return jsonRes(res, 200, []);
      if (req.method === "POST" && u === "/libpod/play/kube?start=true") {
        let b = "";
        req.on("data", (c) => (b += c));
        req.on("end", () => {
          bodies.push(`${req.headers["content-type"]}|${b}`);
          created = true;
          if (opts.playStatus) return jsonRes(res, opts.playStatus, { message: "boom", cause: "boom", response: opts.playStatus });
          jsonRes(res, 200, { Pods: [{ ID: POD_ID, Containers: ["c1", "c2"], ContainerErrors: opts.containerErrors ?? [] }] });
        });
        return;
      }
      if (req.method === "DELETE" && u === `/libpod/pods/${POD_ID}?force=true`) return jsonRes(res, 200, { Id: POD_ID });
      jsonRes(res, 404, { message: "nope" });
    });
    const agent = await startAgent(fake.socketPath, { rateLimitMax: 1000 });
    try {
      await f((body) => fetch(`${agent.base}/api/v1/kube/play`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(body) }), seen, bodies);
    } finally { await agent.close(); await fake.close(); }
  };

  it("plays a checked file and sends Podman the cleaned JSON, not the original text", async () => {
    await run({}, async (play, seen, bodies) => {
      const r = await play({ yaml: `# my comment\n${POD}` });
      assert.equal(r.status, 201);
      const data = ((await r.json()) as { data: { pods: unknown[] } }).data;
      assert.deepEqual(data.pods, [{ id: POD_ID, name: "shop", containers: 2 }]);
      assert.equal(bodies.length, 1);
      assert.match(bodies[0]!, /^application\/x-yaml\|\{"apiVersion":"v1","kind":"Pod"/);
      assert.ok(!bodies[0]!.includes("my comment"));
      assert.ok(!seen.some((s) => s.startsWith("DELETE")));
    });
  });

  it("refuses unsafe or invalid files without calling play", async () => {
    await run({}, async (play, seen) => {
      const r = await play({ yaml: POD.replace("spec:\n", "spec:\n  hostNetwork: true\n") });
      assert.equal(r.status, 400);
      assert.match(((await r.json()) as { error: { message: string } }).error.message, /hostNetwork/);
      assert.equal((await play({ yaml: 5 })).status, 400);
      assert.equal((await play({})).status, 400);
      assert.ok(!seen.some((s) => s.includes("play/kube")));
    });
  });

  it("does not replace an existing pod", async () => {
    await run({ existing: "shop" }, async (play, seen) => {
      const r = await play({ yaml: POD });
      assert.equal(r.status, 409);
      assert.equal(((await r.json()) as { error: { code: string } }).error.code, "NAME_IN_USE");
      assert.ok(!seen.some((s) => s.includes("play/kube")));
    });
  });

  it("removes what was created when Podman reports a container error or fails", async () => {
    await run({ containerErrors: ["image not found"] }, async (play, seen) => {
      const r = await play({ yaml: POD });
      assert.equal(r.status, 502);
      assert.ok(seen.includes(`DELETE /libpod/pods/${POD_ID}?force=true`));
    });
    await run({ playStatus: 500 }, async (play, seen) => {
      const r = await play({ yaml: POD });
      assert.equal(r.status, 502);
      assert.ok(seen.includes(`DELETE /libpod/pods/${POD_ID}?force=true`));
    });
  });
});
