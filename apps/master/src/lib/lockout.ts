import type { DatabaseSync } from "node:sqlite";
import { getDb } from "../database/db";
import { getConfig } from "./config";

/**
 * Lock for local accounts (the built-in admin and local users): after N failed sign-ins in a row the account is locked
 * for some minutes and then free again by itself. State is in the database, so a restart does not lift it. The count
 * starts over when the last failure is older than a day, and only a completed sign-in resets it (a correct password
 * with a wrong second factor does not).
 */
export const FAILURE_WINDOW_MS = 24 * 3600_000;

export interface LockSettings { attempts: number; minutes: number }
export const lockSettings = (): LockSettings => {
  const c = getConfig();
  return { attempts: c.lockAttempts, minutes: c.lockMinutes };
};

type Row = { failed: number; last_failed: number; locked_until: number };
const row = (name: string, db: DatabaseSync) => db.prepare("SELECT failed, last_failed, locked_until FROM login_locks WHERE username = ?").get(name) as Row | undefined;

/** Time (ms since 1970) until which the account is locked, or null. */
export function lockedUntil(name: string, now: number = Date.now(), db: DatabaseSync = getDb()): number | null {
  const r = row(name, db);
  return r && r.locked_until > now ? r.locked_until : null;
}

/** Counts a failed sign-in; returns the end of the lock when this failure locked the account. */
export function recordFailure(name: string, now: number = Date.now(), db: DatabaseSync = getDb(), cfg: LockSettings = lockSettings()): { locked: number | null } {
  const r = row(name, db);
  if (r && r.locked_until > now) return { locked: null };
  const failed = (r && now - r.last_failed < FAILURE_WINDOW_MS ? r.failed : 0) + 1;
  if (failed >= cfg.attempts) {
    const until = now + cfg.minutes * 60_000;
    db.prepare("INSERT INTO login_locks (username, failed, last_failed, locked_until) VALUES (?, 0, ?, ?) ON CONFLICT(username) DO UPDATE SET failed = 0, last_failed = excluded.last_failed, locked_until = excluded.locked_until").run(name, now, until);
    return { locked: until };
  }
  db.prepare("INSERT INTO login_locks (username, failed, last_failed, locked_until) VALUES (?, ?, ?, 0) ON CONFLICT(username) DO UPDATE SET failed = excluded.failed, last_failed = excluded.last_failed, locked_until = 0").run(name, failed, now);
  return { locked: null };
}

/** A completed sign-in: forget the failures. */
export function clearFailures(name: string, db: DatabaseSync = getDb()): void {
  db.prepare("DELETE FROM login_locks WHERE username = ?").run(name);
}

/** Lifts a lock by hand; true when the account was locked. */
export function unlockAccount(name: string, now: number = Date.now(), db: DatabaseSync = getDb()): boolean {
  const was = lockedUntil(name, now, db) !== null;
  clearFailures(name, db);
  return was;
}

/** Locked accounts (name in lower case → end of the lock). */
export function lockedAccounts(now: number = Date.now(), db: DatabaseSync = getDb()): Map<string, number> {
  const rows = db.prepare("SELECT username, locked_until FROM login_locks WHERE locked_until > ?").all(now) as { username: string; locked_until: number }[];
  return new Map(rows.map((r) => [r.username.toLowerCase(), r.locked_until]));
}
