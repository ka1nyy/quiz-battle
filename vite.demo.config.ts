import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** The demo page for GitHub Pages: relative paths, so it works from any folder. */
export default defineConfig({
  root: here("demo"),
  base: "./",
  publicDir: false,
  plugins: [react()],
  resolve: { alias: { "cloudflare:workers": here("demo/runtime/workers.ts") } },
  build: {
    outDir: here("dist-demo"),
    emptyOutDir: true,
    rollupOptions: { input: { index: here("demo/index.html"), phone: here("demo/phone.html") } },
  },
});
