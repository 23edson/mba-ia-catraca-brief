import os from "node:os";
import { defineConfig } from "vitest/config";

export default defineConfig({
  server: {
    fs: {
      allow: [process.cwd(), os.tmpdir()],
    },
  },
  test: {
    environment: "node",
    include: ["apps/api/src/**/*.test.ts", "apps/web/src/**/*.test.ts", "scripts/**/*.test.ts"],
    fileParallelism: false,
  },
});
