import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, ".."),
    },
  },
  test: {
    environment: "node",
    include: ["compliance/**/*.test.ts", "app/api/compliance/**/*.test.ts"],
  },
});
