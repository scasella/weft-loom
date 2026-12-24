import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";
// @ts-expect-error plain JS module shared with the standalone server
import { relay } from "./server/relay.mjs";

const weftRelay: Plugin = {
  name: "weft-relay",
  configureServer: (server) => void server.middlewares.use("/relay", relay),
  configurePreviewServer: (server) => void server.middlewares.use("/relay", relay),
};

export default defineConfig({
  base: "./", // works at any path, such as a GitHub Pages project site
  worker: { format: "es" },
  // Found only inside the worker, so without this the first use would reload the page.
  optimizeDeps: { include: ["@huggingface/transformers"] },
  plugins: [react(), tailwindcss(), weftRelay],
  server: { host: "127.0.0.1", port: 5173 },
  preview: { host: "127.0.0.1", port: 4173 },
  build: { chunkSizeWarningLimit: 700 }, // the recorded demo corpus is about half of the main chunk
  test: { environment: "node", include: ["test/**/*.test.ts"] },
});
