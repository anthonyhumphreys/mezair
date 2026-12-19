import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./compliance/db/schema.ts",
  out: "./compliance/drizzle",
  dialect: "postgresql",
  dbCredentials: { url: process.env.COMPLIANCE_DATABASE_URL ?? "" },
});
