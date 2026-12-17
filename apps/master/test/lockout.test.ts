import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDb } from "../src/database/db";
import { FAILURE_WINDOW_MS, clearFailures, lockedAccounts, lockedUntil, recordFailure, unlockAccount } from "../src/lib/lockout";

const cfg = { attempts: 3, minutes: 15 };
const T = 1_800_000_000_000;

describe("account lock", () => {
  it("locks after the configured number of failures in a row and frees itself later", () => {
    const db = openDb(":memory:");
    assert.equal(recordFailure("max", T, db, cfg).locked, null);
    assert.equal(recordFailure("max", T + 1000, db, cfg).locked, null);
    assert.equal(lockedUntil("max", T + 2000, db), null);
    const r = recordFailure("max", T + 2000, db, cfg);
    assert.equal(r.locked, T + 2000 + 15 * 60_000);
    assert.equal(lockedUntil("max", T + 3000, db), r.locked);
    assert.equal(lockedUntil("MAX", T + 3000, db), r.locked, "names are not case sensitive");
    assert.equal(lockedUntil("max", T + 2000 + 15 * 60_000, db), null, "free again after the time");
    // after the lock a fresh count starts
    assert.equal(recordFailure("max", T + 16 * 60_000 + 3000, db, cfg).locked, null);
  });

  it("does not extend a running lock and keeps accounts apart", () => {
    const db = openDb(":memory:");
    for (let i = 0; i < 3; i++) recordFailure("max", T, db, cfg);
    const until = lockedUntil("max", T + 1, db);
    assert.ok(until);
    assert.equal(recordFailure("max", T + 60_000, db, cfg).locked, null);
    assert.equal(lockedUntil("max", T + 60_000, db), until);
    assert.equal(lockedUntil("other", T + 1, db), null);
    assert.deepEqual([...lockedAccounts(T + 1, db)], [["max", until]]);
  });

  it("a completed sign-in resets the count; old failures are forgotten after a day", () => {
    const db = openDb(":memory:");
    recordFailure("max", T, db, cfg);
    recordFailure("max", T + 1, db, cfg);
    clearFailures("max", db);
    assert.equal(recordFailure("max", T + 2, db, cfg).locked, null);
    assert.equal(recordFailure("max", T + 3, db, cfg).locked, null);
    // the third failure comes more than a day after the second: the count starts again
    assert.equal(recordFailure("max", T + 3 + FAILURE_WINDOW_MS + 1, db, cfg).locked, null);
    assert.equal(lockedUntil("max", T + 3 + FAILURE_WINDOW_MS + 2, db), null);
  });

  it("an administrator can unlock; it says whether the account was locked", () => {
    const db = openDb(":memory:");
    assert.equal(unlockAccount("max", T, db), false);
    for (let i = 0; i < 3; i++) recordFailure("max", T, db, cfg);
    assert.equal(unlockAccount("max", T + 1, db), true);
    assert.equal(lockedUntil("max", T + 2, db), null);
    assert.equal(recordFailure("max", T + 2, db, cfg).locked, null, "counting starts over");
  });

  it("the emergency script unlocks a locked account and writes an audit entry", () => {
    const dir = mkdtempSync(join(tmpdir(), "pm-unlock-"));
    try {
      const path = join(dir, "m.db");
      const db = openDb(path);
      for (let i = 0; i < 3; i++) recordFailure("admin", Date.now(), db, cfg);
      assert.ok(lockedUntil("admin", Date.now(), db));
      db.close();
      const env = { ...process.env, DATABASE_URL: `file:${path}` };
      const out = execFileSync(process.execPath, [join(import.meta.dirname, "../scripts/unlock-account.mjs"), "ADMIN"], { env }).toString();
      assert.match(out, /unlocked/);
      const check = new DatabaseSync(path);
      assert.equal(check.prepare("SELECT COUNT(*) AS n FROM login_locks").get()!.n, 0);
      assert.equal((check.prepare("SELECT action FROM audit").get() as { action: string }).action, "account.unlock");
      check.close();
      assert.match(execFileSync(process.execPath, [join(import.meta.dirname, "../scripts/unlock-account.mjs"), "admin"], { env }).toString(), /not locked/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
