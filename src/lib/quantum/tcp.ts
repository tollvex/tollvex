import { connect } from "node:net";

/*
 * Tiny TCP adapter so the TLS probe does not depend on one socket API.
 * Uses node:net (Workers with nodejs_compat, and Node). To switch to Cloudflare's
 * native API, replace the body with:
 *   const { connect } = await import("cloudflare:sockets");
 *   const s = connect({ hostname: host, port });
 *   const w = s.writable.getWriter();
 *   return { write: (b) => w.write(b), chunks: s.readable, close: () => s.close() };
 * (`s.readable` is a ReadableStream, which is async-iterable in Workers.)
 */

export type Tcp = {
  write(b: Uint8Array): Promise<void>;
  chunks: AsyncIterable<Uint8Array>;
  close(): void;
};

export function openTcp(host: string, port: number, timeoutMs: number): Promise<Tcp> {
  return new Promise((resolve, reject) => {
    const s = connect({ host, port });
    const timer = setTimeout(() => {
      s.destroy();
      reject(new Error(`TCP connect to ${host}:${port} timed out`));
    }, timeoutMs);
    s.once("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    s.once("connect", () => {
      clearTimeout(timer);
      resolve({
        write: (b) => new Promise<void>((ok, bad) => s.write(b, (e) => (e ? bad(e) : ok()))),
        chunks: s as unknown as AsyncIterable<Uint8Array>,
        close: () => s.destroy(),
      });
    });
  });
}
