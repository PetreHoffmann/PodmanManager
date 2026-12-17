import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseYamlDocuments, YamlError } from "../src/podman/yaml.js";

const one = (t: string) => JSON.parse(JSON.stringify(parseYamlDocuments(t)[0]));

describe("yaml reader", () => {
  it("reads mappings, sequences (also at the level of their key), scalars and comments", () => {
    const v = one(`# comment
apiVersion: v1
kind: Pod # trailing
metadata:
  name: web
  labels: {app: web, tier: "front end"}
spec:
  containers:
  - name: a
    image: docker.io/library/nginx:1.27
    ports:
      - containerPort: 80
        hostPort: 8080
    args: ["--x", 'it''s', plain]
    env:
    - name: A
      value: "1"
    - name: B
      value: 'x: y'
  restartPolicy: Never
  empty:
  flag: true
  n: -3
  f: 1.5
  tilde: ~
`);
    assert.equal(v.kind, "Pod");
    assert.deepEqual(v.metadata.labels, { app: "web", tier: "front end" });
    assert.equal(v.spec.containers[0].ports[0].hostPort, 8080);
    assert.deepEqual(v.spec.containers[0].args, ["--x", "it's", "plain"]);
    assert.deepEqual(v.spec.containers[0].env, [{ name: "A", value: "1" }, { name: "B", value: "x: y" }]);
    assert.equal(v.spec.empty, null);
    assert.deepEqual([v.spec.flag, v.spec.n, v.spec.f, v.spec.tilde], [true, -3, 1.5, null]);
  });

  it("reads nested sequences, double quoted escapes and urls", () => {
    const v = one(`a:
  - - 1
    - 2
  - x
url: http://host:8080/path
q: "line\\nnext \\u0041 \\"q\\""
`);
    assert.deepEqual(v.a, [[1, 2], "x"]);
    assert.equal(v.url, "http://host:8080/path");
    assert.equal(v.q, 'line\nnext A "q"');
  });

  it("reads block scalars", () => {
    const v = one(`literal: |
  one
  two

folded: >
  a
  b

  c
strip: |-
  x
keep: |+
  y

after: 1
`);
    assert.equal(v.literal, "one\ntwo\n");
    assert.equal(v.folded, "a b\nc\n");
    assert.equal(v.strip, "x");
    assert.equal(v.keep, "y\n\n");
    assert.equal(v.after, 1);
  });

  it("splits documents", () => {
    const d = parseYamlDocuments("a: 1\n---\n# only a comment\n---\nb: 2\n...\n");
    assert.deepEqual(JSON.parse(JSON.stringify(d)), [{ a: 1 }, { b: 2 }]);
  });

  it("rejects what it does not support, with a line number", () => {
    for (const [t, re] of [
      ["a: &x 1", /anchors/], ["a: *x", /anchors/], ["a: !!str x", /anchors/], ["a:\n\tb: 1", /tabs/], ["a: 1\na: 2", /duplicate key/],
      ["? a\n: b", /complex keys/], ["a: 'open", /not closed/], ["<<: {a: 1}", /merge/], ["a: [1, 2", /expected/], ["a: 1\n  b: 2", /indentation/],
      ["%YAML 1.2\n---\na: 1", /directives/], ["a: {b: 1, b: 2}", /duplicate key/],
    ] as const) {
      assert.throws(() => parseYamlDocuments(t), (e: Error) => e instanceof YamlError && re.test(e.message) && /line \d+/.test(e.message), t);
    }
  });

  it("does not turn __proto__ into a prototype", () => {
    const v = parseYamlDocuments("__proto__:\n  polluted: 1\n")[0] as Record<string, unknown>;
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.deepEqual(Object.keys(v), ["__proto__"]);
  });
});
