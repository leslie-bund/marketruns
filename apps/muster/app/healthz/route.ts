export function GET(): Response {
  return Response.json({ ok: true, service: "market-runs-muster" });
}
