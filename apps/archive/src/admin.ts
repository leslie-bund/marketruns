const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

export interface ListParams {
  limit: number;
  offset: number;
}

export function parseListParams(url: URL): ListParams | Response {
  const limitRaw = url.searchParams.get("limit");
  const offsetRaw = url.searchParams.get("offset");
  const limit = limitRaw === null ? DEFAULT_LIMIT : Number(limitRaw);
  const offset = offsetRaw === null ? 0 : Number(offsetRaw);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    return Response.json({ error: "invalid-query", message: `limit must be an integer between 1 and ${MAX_LIMIT}` }, { status: 400 });
  }
  if (!Number.isInteger(offset) || offset < 0) {
    return Response.json({ error: "invalid-query", message: "offset must be a non-negative integer" }, { status: 400 });
  }
  return { limit, offset };
}

export function optionalFilter(url: URL, name: string): string | null {
  const value = url.searchParams.get(name);
  return value === null || value === "" ? null : value;
}
