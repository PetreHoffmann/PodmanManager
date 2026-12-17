import { request } from "node:http";
import { stat } from "node:fs/promises";

export type PodmanErrorCode =
  | "SOCKET_MISSING"
  | "SOCKET_UNREACHABLE"
  | "PODMAN_API_ERROR"
  | "PODMAN_TIMEOUT"
  | "NAME_IN_USE"
  | "MANAGED_BY_SYSTEMD"
  | "CONTAINER_RUNNING"
  | "CONTAINER_PROTECTED"
  | "POD_RUNNING"
  | "SYSTEMD_DISABLED"
  | "SYSTEMD_UNAVAILABLE"
  | "UNIT_NOT_FOUND"
  | "UNIT_PROTECTED"
  | "UNIT_FAILED"
  | "SYSTEMD_NOT_RESTARTED"
  | "CONTAINER_NOT_FOUND"
  | "POD_NOT_FOUND"
  | "IMAGE_NOT_FOUND"
  | "IMAGE_IN_USE"
  | "IMAGE_PROTECTED"
  | "STATS_UNAVAILABLE"
  | "VOLUME_NOT_FOUND"
  | "VOLUME_IN_USE"
  | "NETWORK_NOT_FOUND"
  | "NETWORK_IN_USE"
  | "NETWORK_PROTECTED"
  | "INVALID_PARAM"
  | "LOGS_TOO_LARGE";

export class PodmanError extends Error {
  constructor(
    readonly code: PodmanErrorCode,
    message: string,
    readonly upstreamStatus?: number,
  ) {
    super(message);
  }
}

export interface PodmanResponse {
  status: number;
  body: Buffer;
  headers: Record<string, string | string[] | undefined>;
}

const MAX_BODY = 32 * 1024 * 1024;
export const TOO_LARGE_MESSAGE = "Podman response too large";

export class PodmanClient {
  constructor(
    readonly socketPath: string,
    private readonly timeoutMs: number,
  ) {}

  /** Checks that the socket path exists and is a unix socket. */
  async checkSocket(): Promise<void> {
    try {
      const s = await stat(this.socketPath);
      if (!s.isSocket()) {
        throw new PodmanError("SOCKET_MISSING", `${this.socketPath} is not a socket`);
      }
    } catch (e) {
      if (e instanceof PodmanError) throw e;
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        throw new PodmanError("SOCKET_MISSING", `Podman socket not found: ${this.socketPath}`);
      }
      throw new PodmanError("SOCKET_UNREACHABLE", `Cannot access socket (${code ?? "error"})`);
    }
  }

  /**
   * POST whose answer is a stream that may not end (exec output). Ends at the end of the stream, when `maxBytes` have
   * arrived or after `timeoutMs`; in the last two cases the connection is closed (which stops an attached exec).
   */
  stream(path: string, json: unknown, opts: { timeoutMs: number; maxBytes: number }): Promise<StreamResult> {
    const payload = Buffer.from(JSON.stringify(json), "utf8");
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0, status = 0, done = false, truncated = false, timedOut = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ status, body: Buffer.concat(chunks), truncated, timedOut });
      };
      const req = request(
        { socketPath: this.socketPath, method: "POST", path, headers: { Host: "d", "Content-Type": "application/json", "Content-Length": String(payload.length) } },
        (res) => {
          status = res.statusCode ?? 0;
          res.on("data", (c: Buffer) => {
            size += c.length;
            if (size > opts.maxBytes) {
              truncated = true;
              req.destroy();
              return;
            }
            chunks.push(c);
          });
          res.on("end", finish);
          res.on("close", finish);
          res.on("error", () => finish());
        },
      );
      const timer = setTimeout(() => {
        timedOut = true;
        req.destroy();
      }, opts.timeoutMs);
      req.on("error", (e) => {
        if (truncated || timedOut) return finish();
        if (!done) {
          done = true;
          clearTimeout(timer);
          reject(mapError(e));
        }
      });
      req.end(payload);
    });
  }

  /** Low-level call. Only invoked with fixed paths built by PodmanService. */
  call(method: "GET" | "POST" | "DELETE", path: string, opts: { maxBytes?: number; timeoutMs?: number; json?: unknown; text?: { body: string; contentType: string } } = {}): Promise<PodmanResponse> {
    const limit = opts.maxBytes ?? MAX_BODY;
    const payload = opts.text ? Buffer.from(opts.text.body, "utf8") : opts.json === undefined ? null : Buffer.from(JSON.stringify(opts.json), "utf8");
    const contentType = opts.text?.contentType ?? "application/json";
    return new Promise((resolve, reject) => {
      const req = request(
        {
          socketPath: this.socketPath,
          method,
          path,
          headers: { Host: "d", Accept: "application/json", ...(payload ? { "Content-Type": contentType, "Content-Length": String(payload.length) } : {}) },
          timeout: opts.timeoutMs ?? this.timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (c: Buffer) => {
            size += c.length;
            if (size > limit) {
              req.destroy(new PodmanError("PODMAN_API_ERROR", TOO_LARGE_MESSAGE));
              return;
            }
            chunks.push(c);
          });
          res.on("end", () =>
            resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks), headers: res.headers }),
          );
          res.on("error", (e) => reject(mapError(e)));
        },
      );
      req.on("timeout", () =>
        req.destroy(new PodmanError("PODMAN_TIMEOUT", "Podman API timed out")),
      );
      req.on("error", (e) => reject(mapError(e)));
      req.end(payload ?? undefined);
    });
  }
}

/** Result of {@link PodmanClient.stream}: what arrived before the stream ended, was cut at the size limit or the time limit. */
export interface StreamResult {
  status: number;
  body: Buffer;
  truncated: boolean;
  timedOut: boolean;
}

function mapError(e: unknown): PodmanError {
  if (e instanceof PodmanError) return e;
  const code = (e as NodeJS.ErrnoException).code;
  if (code === "ENOENT") return new PodmanError("SOCKET_MISSING", "Podman socket not found");
  if (code === "ECONNREFUSED" || code === "EACCES" || code === "EPERM") {
    return new PodmanError("SOCKET_UNREACHABLE", `Podman socket unreachable (${code})`);
  }
  return new PodmanError("PODMAN_API_ERROR", `Podman connection error (${code ?? "unknown"})`);
}
