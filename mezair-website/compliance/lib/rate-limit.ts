import { Redis } from "@upstash/redis";

let redis: Redis | undefined;
function getRedis() {
  if (!redis) {
    if (!process.env.UPSTASH_REDIS_REST_URL || !process.env.UPSTASH_REDIS_REST_TOKEN) {
      if (process.env.NODE_ENV === "production") throw new Error("RATE_LIMIT_NOT_CONFIGURED");
      return;
    }
    redis = new Redis({
      url: process.env.UPSTASH_REDIS_REST_URL,
      token: process.env.UPSTASH_REDIS_REST_TOKEN
    });
  }
  return redis;
}

export async function enforceRateLimit(keys: string[], limit = 120, windowSeconds = 60) {
  const client = getRedis();
  if (!client) return;
  for (const key of keys) {
    const count = await client.incr(`rate:${key}`);
    if (count === 1) await client.expire(`rate:${key}`, windowSeconds);
    if (count > limit) throw new Error("RATE_LIMITED");
  }
}
