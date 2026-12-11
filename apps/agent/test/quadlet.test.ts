import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PodmanError } from "../src/podman/client.js";
import { PodmanService } from "../src/podman/service.js";
import { PodmanClient } from "../src/podman/client.js";
import { SystemdControl, loadSystemdSettings, type QuadletAction } from "../src/systemd/quadlet.js";
import { ID, auth, jsonRes, startAgent, startFakePodman } from "./helpers.js";
import { startFakeSystemd, type FakeUnit } from "./fake-systemd.js";

const units = (): FakeUnit[] => [
  { name: "cockpit.service", source: "/home/u/.config/containers/systemd/cockpit.container", state: "inactive", description: "Cockpit" },
  { name: "luna.service", source: "/home/u/.config/containers/systemd/luna.container", state: "active" },
  { name: "cockpit-network.service", source: "/home/u/.config/containers/systemd/cockpit.network", state: "active" },
  { name: "podmanmanager-agent.service", source: "/home/u/.config/containers/systemd/podmanmanager-agent.container", state: "active" },
];
const fast = { pollMs: 5, waitMs: 2000, timeoutMs: 2000 };
const ctl = (path: string, excluded: string[] = ["podmanmanager-agent.service"]) => new SystemdControl({ socketPath: path, excluded: async () => excluded, uid: 1002, ...fast });
const code = async (p: Promise<unknown>) => { try { await p; return "no error"; } catch (e) { return e instanceof PodmanError ? e.code : String(e); } };

describe("settings", () => {
  it("is off by default, the socket has a default", () => {
    assert.deepEqual(loadSystemdSettings({}), { enabled: false, socket: "/run/systemd-user/private" });
    assert.deepEqual(loadSystemdSettings({ SYSTEMD_CONTROL: "true", SYSTEMD_SOCKET: "/x/private" }), { enabled: true, socket: "/x/private" });
  });
});

describe("Quadlet units through systemd", () => {
  it("lists only units generated from .container files, without the agent's own unit", async () => {
    const f = await startFakeSystemd(units());
    try {
      const l = await ctl(f.socketPath).list();
      assert.deepEqual(l.map((u) => [u.unit, u.name, u.activeState]), [["cockpit.service", "cockpit", "inactive"], ["luna.service", "luna", "active"]]);
      assert.equal(l[0]!.description, "Cockpit");
    } finally { await f.close(); }
  });

  it("asks again on a fresh connection when systemd does not answer a read call", async () => {
    const f = await startFakeSystemd(units());
    f.silent = 1;
    try {
      const c = new SystemdControl({ socketPath: f.socketPath, uid: 1002, timeoutMs: 300, excluded: async () => [] });
      assert.equal(await c.manages("luna.service"), true);
    } finally { await f.close(); }
  });

  it("starts an inactive unit and waits for the job; a unit that is already running is left alone", async () => {
    const f = await startFakeSystemd(units());
    try {
      const c = ctl(f.socketPath);
      assert.deepEqual(await c.act("cockpit.service", "start"), { unit: "cockpit.service", activeState: "active", changed: true });
      assert.ok(f.calls.includes("StartUnit cockpit.service"));
      assert.ok(f.calls.filter((x) => x === "ListJobs").length >= 3, "polled until the job was gone");
      f.calls.length = 0;
      assert.equal((await c.act("cockpit.service", "start")).changed, false);
      assert.ok(!f.calls.some((x) => x.startsWith("StartUnit")));
    } finally { await f.close(); }
  });

  it("stops and restarts", async () => {
    const f = await startFakeSystemd(units());
    try {
      const c = ctl(f.socketPath);
      assert.deepEqual(await c.act("luna.service", "stop"), { unit: "luna.service", activeState: "inactive", changed: true });
      assert.equal((await c.act("luna.service", "stop")).changed, false, "already stopped");
      assert.equal((await c.act("luna.service", "restart")).activeState, "active");
      assert.ok(f.calls.includes("RestartUnit luna.service"));
    } finally { await f.close(); }
  });

  it("refuses the agent's own unit, network units and unknown units, and bad names", async () => {
    const f = await startFakeSystemd(units());
    try {
      const c = ctl(f.socketPath);
      assert.equal(await code(c.act("podmanmanager-agent.service", "stop")), "UNIT_PROTECTED");
      assert.equal(await code(c.act("cockpit-network.service", "stop")), "UNIT_NOT_FOUND");
      assert.equal(await code(c.act("nope.service", "start")), "UNIT_NOT_FOUND");
      assert.equal(await code(c.act("../etc/passwd", "start")), "INVALID_PARAM");
      assert.equal(await code(c.act("cockpit", "start")), "INVALID_PARAM");
      assert.ok(!f.calls.some((x) => /^(Start|Stop|Restart)Unit/.test(x)), "nothing was sent to systemd");
      assert.equal(await c.manages("cockpit.service"), true);
      assert.equal(await c.manages("podmanmanager-agent.service"), false);
      assert.equal(await c.manages("cockpit-network.service"), false);
    } finally { await f.close(); }
  });

  it("reports a unit that does not come up", async () => {
    const f = await startFakeSystemd([{ name: "bad.service", source: "/h/bad.container", state: "inactive", startResult: "failed" }]);
    try {
      assert.equal(await code(ctl(f.socketPath).act("bad.service", "start")), "UNIT_FAILED");
    } finally { await f.close(); }
  });

  it("a job that does not finish in time is not an error: the state in between is reported as pending", async () => {
    const f = await startFakeSystemd([{ name: "slow.service", source: "/h/slow.container", state: "inactive" }]);
    f.jobPolls = 100000;
    try {
      const r = await new SystemdControl({ socketPath: f.socketPath, excluded: async () => [], pollMs: 5, waitMs: 100, timeoutMs: 2000 }).act("slow.service", "start");
      assert.deepEqual([r.changed, r.pending, r.unit], [true, true, "slow.service"]);
    } finally { await f.close(); }
  });

  it("a stop needs few calls and logs how long systemd took", async () => {
    const f = await startFakeSystemd(units());
    const logs: string[] = [];
    try {
      await new SystemdControl({ socketPath: f.socketPath, excluded: async () => [], pollMs: 5, waitMs: 2000, timeoutMs: 2000, log: { info: (m) => logs.push(m), error: (m) => logs.push(m) } }).act("luna.service", "stop");
      assert.ok(!f.calls.includes("ListUnitFiles"), "the other units are not loaded for one action");
      assert.ok(f.calls.length <= 8, f.calls.join(", "));
      assert.ok(logs.some((l) => /luna\.service stop: queued after \d+ ms/.test(l)) && logs.some((l) => /finished after \d+ ms, state inactive/.test(l)), logs.join(" | "));
    } finally { await f.close(); }
  });

  it("an unreachable socket is SYSTEMD_UNAVAILABLE", async () => {
    assert.equal(await code(ctl("/nonexistent/private").list()), "SYSTEMD_UNAVAILABLE");
  });
});

describe("Quadlet routes of the agent", () => {
  const withAgent = async (f: (get: (p: string) => Promise<Response>, post: (p: string) => Promise<Response>, sys: Awaited<ReturnType<typeof startFakeSystemd>>) => Promise<void>, enabled = true) => {
    const sys = await startFakeSystemd(units());
    const fake = await startFakePodman((_req, res) => jsonRes(res, 404, { message: "nope" }));
    const agent = await startAgent(fake.socketPath, { rateLimitMax: 1000 }, undefined, undefined, [], enabled ? ctl(sys.socketPath) : undefined);
    try { await f((p) => fetch(agent.base + p, { headers: auth }), (p) => fetch(agent.base + p, { method: "POST", headers: auth }), sys); }
    finally { await agent.close(); await fake.close(); await sys.close(); }
  };

  it("are off without SYSTEMD_CONTROL: 403, and health says so", async () => {
    await withAgent(async (get, post) => {
      const r = await get("/api/v1/quadlet");
      assert.equal(r.status, 403);
      assert.equal(((await r.json()) as { error: { code: string } }).error.code, "SYSTEMD_DISABLED");
      assert.equal((await post("/api/v1/quadlet/cockpit.service/start")).status, 403);
    }, false);
  });

  it("list the units and run the three actions", async () => {
    await withAgent(async (get, post, sys) => {
      const l = (await (await get("/api/v1/quadlet")).json()) as { data: { unit: string }[] };
      assert.deepEqual(l.data.map((u) => u.unit), ["cockpit.service", "luna.service"]);
      for (const a of ["start", "stop", "restart"] as QuadletAction[]) {
        const r = await post(`/api/v1/quadlet/cockpit.service/${a}`);
        assert.equal(r.status, 200, a);
        assert.equal(((await r.json()) as { data: { action: string } }).data.action, a);
      }
      assert.ok(sys.calls.includes("StartUnit cockpit.service") && sys.calls.includes("StopUnit cockpit.service") && sys.calls.includes("RestartUnit cockpit.service"));
      assert.equal((await post("/api/v1/quadlet/podmanmanager-agent.service/stop")).status, 409);
      assert.equal((await post("/api/v1/quadlet/nope.service/start")).status, 404);
      assert.equal((await post("/api/v1/quadlet/..%2Fx/start")).status, 400);
      assert.equal((await post("/api/v1/quadlet/cockpit.service/delete")).status, 404);
      assert.equal((await get("/api/v1/quadlet/cockpit.service/start")).status, 405);
    });
  });

  it("health reports systemdControl", async () => {
    await withAgent(async (get) => {
      assert.equal(((await (await get("/api/v1/health")).json()) as { data: { systemdControl: boolean } }).data.systemdControl, true);
    });
  });
});

describe("container actions of a Quadlet container", () => {
  const CID = "e".repeat(64), NEW = "f".repeat(64);
  const labels = { PODMAN_SYSTEMD_UNIT: "luna.service" };
  const run = async (opts: { withSystemd: boolean; autoRemove?: boolean }, f: (svc: PodmanService, sys: Awaited<ReturnType<typeof startFakeSystemd>>, podmanCalls: string[]) => Promise<void>) => {
    const sys = await startFakeSystemd(units());
    const podmanCalls: string[] = [];
    let alive = true;
    const fake = await startFakePodman((req, res) => {
      const u = (req.url ?? "").replace(/^\/v[\d.]+/, "");
      podmanCalls.push(`${req.method} ${u}`);
      if (u === "/libpod/_ping") return jsonRes(res, 200, "OK");
      if (u === `/libpod/containers/${CID}/json`) return alive ? jsonRes(res, 200, { Id: CID, Name: "luna", ImageName: "docker.io/library/nginx", State: { Status: "running" }, Config: { Labels: labels }, HostConfig: { AutoRemove: opts.autoRemove !== false } }) : jsonRes(res, 404, { message: "no such container" });
      if (u === `/libpod/containers/${NEW}/json`) return jsonRes(res, 200, { Id: NEW, Name: "luna", ImageName: "docker.io/library/nginx", State: { Status: "running" }, Config: { Labels: labels } });
      if (u === `/libpod/containers/${CID}/stop?timeout=10`) { alive = false; return jsonRes(res, 204); }
      if (u.startsWith("/libpod/containers/json?filters=")) return jsonRes(res, 200, [{ Id: NEW }]);
      jsonRes(res, 404, { message: "nope" });
    });
    const svc = new PodmanService(new PodmanClient(fake.socketPath, 2000), 10);
    if (opts.withSystemd) svc.systemd = ctl(sys.socketPath);
    try { await f(svc, sys, podmanCalls); } finally { await fake.close(); await sys.close(); }
  };

  it("with systemd control, stop and restart go to the unit, not to Podman", async () => {
    await run({ withSystemd: true }, async (svc, sys, calls) => {
      const s = await svc.act(CID, "stop");
      assert.equal(s.changed, true);
      assert.equal(s.container.state, "exited");
      assert.ok(sys.calls.includes("StopUnit luna.service"));
      assert.ok(!calls.some((c) => c.includes("/stop")), "Podman was not asked to stop");
      const r = await svc.act(CID, "restart");
      assert.equal(r.container.id, NEW);
      assert.equal(r.container.state, "running");
      assert.ok(sys.calls.includes("RestartUnit luna.service"));
    });
  });

  it("without systemd control, stopping a --rm container is a result, not an error", async () => {
    await run({ withSystemd: false }, async (svc) => {
      const s = await svc.act(CID, "stop");
      assert.equal(s.changed, true);
      assert.equal(s.container.state, "exited");
      assert.equal(s.container.name, "luna");
    });
  });
});
