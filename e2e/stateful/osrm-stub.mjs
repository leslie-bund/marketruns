import { createServer } from "node:http";

const port = Number(process.env.STATEFUL_OSRM_PORT ?? 5050);
const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
  if (url.pathname === "/healthz") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true, mode: "synthetic-osrm-test-double" }));
    return;
  }
  if (!url.pathname.startsWith("/trip/v1/driving/")) {
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ code: "NoRoute" }));
    return;
  }
  const coordinates = url.pathname.split("/").at(-1).split(";").map((pair) => pair.split(",").map(Number));
  if (coordinates.length < 2 || coordinates.some(([longitude, latitude]) => !Number.isFinite(longitude) || !Number.isFinite(latitude))) {
    response.writeHead(400, { "content-type": "application/json" });
    response.end(JSON.stringify({ code: "InvalidQuery" }));
    return;
  }
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify({
    code: "Ok",
    trips: [{ distance: 10_000, duration: 600, geometry: { coordinates } }],
    waypoints: coordinates.map((_, waypoint_index) => ({ waypoint_index })),
  }));
});
server.listen(port, "127.0.0.1", () => console.log(`Synthetic OSRM test double listening on 127.0.0.1:${port}`));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close(() => process.exit(0)));
