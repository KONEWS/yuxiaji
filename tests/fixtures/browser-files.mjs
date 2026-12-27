import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { buffer } from "node:stream/consumers";

function fileRequest(method, path, type = "") {
  if (path === "/api/media-assets") return method === "POST" && type.startsWith("multipart/form-data");
  return path === "/api/backup/archive" && (method === "PUT" ||
    (method === "POST" && type.startsWith("application/x-www-form-urlencoded")));
}

// WebKit's intercepted multipart body omits file bytes and route.fulfill does
// not start native attachment downloads. Pass only these transfers over loopback.
export async function browserFiles(dispatch, errors) {
  const key = randomUUID();
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, origin);
      const { method, headers } = request;
      if (url.origin !== origin || headers["x-fixture-key"] !== key ||
          !fileRequest(method, url.pathname, headers["content-type"])) {
        response.writeHead(403).end();
        return;
      }
      delete headers["x-fixture-key"];
      const result = await dispatch(url.href, method, headers, await buffer(request));
      response.writeHead(result.status, result.headers).end(result.body);
    } catch (error) {
      errors.push(error.message);
      response.writeHead(500).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  return {
    origin,
    handles: ({ method, path, req }) => fileRequest(method, path, req.headers()["content-type"]),
    send: route => route.continue({ headers: { ...route.request().headers(), "x-fixture-key": key } }),
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
