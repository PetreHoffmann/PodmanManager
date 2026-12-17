// Emergency unlock of a local account that is locked after too many failed sign-ins (it also unlocks itself after
// LOGIN_LOCK_MINUTES). Run on the host with access to the master container:
//   podman exec podmanmanager-master node /app/unlock-account.mjs admin
// It needs no password: whoever may run commands in the container controls the database anyway.
import { DatabaseSync } from "node:sqlite";

const user = process.argv[2];
if (!user || user.startsWith("-")) {
  console.error("Usage: node unlock-account.mjs <account>   (admin, or the name of a local user)");
  process.exit(2);
}
const path = (process.env.DATABASE_URL || "file:./data/master.db").replace(/^file:/, "");
const db = new DatabaseSync(path);
db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
try {
  const r = db.prepare("SELECT locked_until FROM login_locks WHERE username = ? COLLATE NOCASE").get(user);
  const locked = r && Number(r.locked_until) > Date.now();
  db.prepare("DELETE FROM login_locks WHERE username = ? COLLATE NOCASE").run(user);
  db.prepare("DELETE FROM pending_logins WHERE username = ? COLLATE NOCASE").run(user);
  if (!locked) {
    console.log(`"${user}" is not locked; failed attempts counted so far were reset.`);
  } else {
    db.prepare("INSERT INTO audit (ts, username, kind, action, target) VALUES (?, 'host', 'cli', 'account.unlock', ?)").run(new Date().toISOString(), user);
    console.log(`"${user}" is unlocked and can sign in again.`);
  }
} catch (e) {
  console.error(`Failed: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
} finally {
  db.close();
}
