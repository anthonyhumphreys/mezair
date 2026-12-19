import { createHash } from "node:crypto";
import { Redis } from "@upstash/redis";
import { sql } from "drizzle-orm";
import { getDb } from "@/compliance/db";
import { requestWindows } from "@/compliance/db/schema";

let redis: Redis | undefined;

export async function enforceRateLimit(keys: string[], limit = 120, windowSeconds = 60) {
  const { UPSTASH_REDIS_REST_URL: url, UPSTASH_REDIS_REST_TOKEN: token } = process.env;
  if (Boolean(url) !== Boolean(token)) throw new Error("RATE_LIMIT_NOT_CONFIGURED");
  for (const raw of keys) {
    const key = "compliance:" + createHash("sha256").update(raw).digest("hex");
    if (url && token) {
      redis ??= new Redis({ url, token });
      const [count] = await redis.multi().incr(key).expire(key, windowSeconds, "NX").exec<[number, number]>();
      if (count > limit) throw new Error("RATE_LIMITED");
      continue;
    }
    // One atomic window across all serverless instances. Use database time throughout.
    const expiry = sql`now() + ${windowSeconds} * interval '1 second'`;
    const expired = sql`${requestWindows.expiresAt} <= now()`;
    const [window] = await getDb()
      .insert(requestWindows)
      .values({ key, count: 1, expiresAt: expiry })
      .onConflictDoUpdate({
        target: requestWindows.key,
        set: {
          count: sql`case when ${expired} then 1 else ${requestWindows.count} + 1 end`,
          expiresAt: sql`case when ${expired} then ${expiry} else ${requestWindows.expiresAt} end`,
        },
      })
      .returning({ count: requestWindows.count });
    if (window.count > limit) throw new Error("RATE_LIMITED");
  }
}
