/// <reference types="vitest/config" />
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// apps/admin_api/frontend's Vite config. `base: "/"` (absolute) so assets still resolve on
// deep or trailing-slash routes like /users/ (a relative base resolved them
// under /users/ and the SPA fallback answered with HTML). Assumes the UI is
// served at the domain root.
export default defineConfig({
  base: "/",
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "dist",
    sourcemap: true,
  },
  server: {
    // Local `vite dev` proxies API calls to a real apps/admin_api process
    // running on its own Compose port (docker-compose.yml's
    // ADMIN_API_PORT, default 8001) — only used for the `npm run dev` inner
    // loop; the built `dist/` (same-origin, no proxy) is what actually
    // ships.
    proxy: {
      "/api": "http://localhost:8001",
      "/healthz": "http://localhost:8001",
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    css: false,
  },
});
