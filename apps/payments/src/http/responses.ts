export function collectionsUnavailable(): Response {
  return Response.json(
    { error: "collection-unavailable", message: "no collection provider is configured on this worker" },
    { status: 503 },
  );
}

export function payablesUnavailable(): Response {
  return Response.json(
    { error: "payables-unconfigured", message: "Platform Delivery Payable persistence is required" },
    { status: 503 },
  );
}
