import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  define: {
    "process.env.IS_PREACT": JSON.stringify("false"),
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src/ui"),
      "@shared": path.resolve(__dirname, "src/shared"),
    },
  },
  build: {
    outDir: "dist/ui",
    emptyOutDir: true,
  },
  server: {
    host: "127.0.0.1",
    port: 4721,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4722",
        changeOrigin: true,
      },
      "/ws": {
        target: "ws://127.0.0.1:4722",
        ws: true,
      },
    },
  },
});
