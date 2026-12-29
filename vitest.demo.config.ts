import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/** The demo runs the room in a browser tab, so its tests run it in Node rather than in workerd. */
export default defineConfig({
  resolve: {
    alias: {
      "cloudflare:workers": fileURLToPath(new URL("demo/runtime/workers.ts", import.meta.url)),
    },
  },
  test: { include: ["demo/**/*.test.ts"], environment: "node" },
});
