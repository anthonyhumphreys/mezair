import { attachDatabasePool } from "@vercel/functions";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

let database: ReturnType<typeof drizzle<typeof schema>> | undefined;

export function getDb() {
  if (!database) {
    const url = process.env.COMPLIANCE_DATABASE_URL;
    if (!url) throw new Error("COMPLIANCE_DATABASE_URL is not configured");
    const pool = new Pool({ connectionString: url });
    attachDatabasePool(pool);
    database = drizzle(pool, { schema });
  }
  return database;
}
