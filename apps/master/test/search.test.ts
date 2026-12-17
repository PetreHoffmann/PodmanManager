import { test } from "node:test";
import assert from "node:assert/strict";
import { buildHits, normalizeQuery, type SearchData } from "../src/lib/search";

const a = { id: 1, agent_id: "web-1", hostname: "web01.example", address: "10.0.0.5" };
const b = { id: 2, agent_id: "db-1", hostname: "db01.example", address: "10.0.0.6" };
const data: SearchData = {
  hosts: [a, b],
  containers: [
    { agent: a, items: [{ id: "abc123", name: "nginx", image: "docker.io/library/nginx:1", state: "running", status: "Up", createdAt: null, startedAt: null, podName: "webpod" }] },
    { agent: b, items: [{ id: "def456", name: "postgres", image: "postgres:16", state: "exited", status: "", createdAt: null, startedAt: null }] },
  ],
  pods: [{ agent: a, items: [{ id: "p1", name: "webpod", status: "running", createdAt: null, containers: [{ id: "abc123", name: "nginx", state: "running", infra: false }] }] }],
  images: [{ agent: b, items: [{ id: "sha256aaaa", tags: ["postgres:16", "postgres:latest"], size: 1, createdAt: null, containers: 1, dangling: false, protected: false }, { id: "ffff00001111", tags: [], size: 1, createdAt: null, containers: 0, dangling: true, protected: false }] }],
  networks: [{ agent: a, items: [{ name: "appnet", id: "n1", driver: "bridge", subnets: ["10.89.0.0/24"], internal: false, dnsEnabled: true, ipv6: false, containers: [], protected: false }] }],
  volumes: [{ agent: a, items: [{ name: "pgdata", driver: "local", createdAt: null, size: null, unused: false, anonymous: false }] }],
};

test("search finds across kinds, case-insensitive", () => {
  const hits = buildHits("NGINX", data);
  assert.deepEqual(hits.map((h) => h.kind), ["container", "pod"]);
  assert.equal(hits[0]!.href, "/containers/1/abc123");
  assert.equal(hits[1]!.href, "/pods/1/p1");
});

test("search matches host, image tag, dangling id, subnet, volume", () => {
  assert.equal(buildHits("db01", data)[0]!.kind, "host");
  assert.equal(buildHits("postgres:latest", data).filter((h) => h.kind === "image").length, 1);
  assert.equal(buildHits("ffff0000", data)[0]!.title.startsWith("<dangling>"), true);
  assert.equal(buildHits("10.89.", data)[0]!.kind, "network");
  assert.equal(buildHits("pgdata", data)[0]!.kind, "volume");
  assert.deepEqual(buildHits("zzz-nothing", data), []);
});

test("normalizeQuery trims and caps", () => {
  assert.equal(normalizeQuery("  ab "), "ab");
  assert.equal(normalizeQuery(undefined), "");
  assert.equal(normalizeQuery("x".repeat(500)).length, 100);
});
