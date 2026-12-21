export const ACQUIRE_LEASE_SCRIPT = `
local acquired = redis.call("SET", KEYS[1], ARGV[1], "NX", "PX", ARGV[2])
if not acquired then
  return 0
end
return redis.call("INCR", KEYS[2])
`;

export const RELEASE_LEASE_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end
return 0
`;

export const WRITE_ENTRY_SCRIPT = `
if redis.call("GET", KEYS[2]) ~= ARGV[1] then
  return 0
end
if redis.call("GET", KEYS[3]) ~= ARGV[2] then
  return 0
end
redis.call("SET", KEYS[1], ARGV[3], "PX", ARGV[4])
return 1
`;

export const ORIGIN_TOKEN_SCRIPT = `
local capacity = tonumber(ARGV[1])
local refill = tonumber(ARGV[2])
local interval = tonumber(ARGV[3])
local now = tonumber(ARGV[4])
local state = { tokens = capacity, updatedAt = now }
local current = redis.call("GET", KEYS[1])
if current then
  state = cjson.decode(current)
end
local elapsed = math.max(0, now - state.updatedAt)
state.tokens = math.min(capacity, state.tokens + elapsed * refill / interval)
state.updatedAt = now
local allowed = 0
if state.tokens >= 1 then
  state.tokens = state.tokens - 1
  allowed = 1
end
redis.call("SET", KEYS[1], cjson.encode(state), "PX", math.max(1000, interval * 2))
return allowed
`;
