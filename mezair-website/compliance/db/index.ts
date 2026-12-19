import { complianceDatabaseUrl } from "../lib/config";
import { attachDatabasePool } from "@vercel/functions";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

let database: ReturnType<typeof drizzle<typeof schema>> | undefined;

export function getDb() {
  if (!database) {
    const url = complianceDatabaseUrl();
    if (!url) throw new Error("COMPLIANCE_DATABASE_URL is not configured");
    const pool = new Pool({
      connectionString: url,
      max: 5,
      connectionTimeoutMillis: 10000,
      idleTimeoutMillis: 5000,
    });
    attachDatabasePool(pool);
    database = drizzle(pool, { schema });
  }
  return database;
}
