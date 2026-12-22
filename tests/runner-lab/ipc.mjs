import { createServer, request } from "node:http";
import { chmodSync, rmSync } from "node:fs";

export async function read(stream) {
  let data = "";
  stream.setEncoding("utf8");
  for await (const part of stream) {
    data += part;
    if (data.length > 65536) throw Error("size");
  }
  return data ? JSON.parse(data) : null;
}
export function serve(path, fn) {
  rmSync(path, { force: true });
  const server = createServer(
    { maxHeaderSize: 1024, requestTimeout: 5000 },
    async (req, res) => {
      try {
        if (req.method !== "POST" || req.url !== "/") throw Error("request");
        const body = await fn(await read(req));
        res.end(JSON.stringify(body));
      } catch {
        res.writeHead(400).end("null");
      }
    },
  );
  server.maxConnections = 32;
  server.listen(path, () => chmodSync(path, 0o666));
}
export function call(socketPath, message) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath,
        method: "POST",
        agent: false,
        signal: AbortSignal.timeout(45000),
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(Error("rejected"));
          return;
        }
        read(res).then(resolve, reject);
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify(message));
  });
}
