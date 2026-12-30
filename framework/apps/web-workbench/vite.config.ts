import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig(() => ({
  define: { __LOCAL_PRODUCT_ARCHIVE__: "null" },
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4310",
        changeOrigin: true,
        configure(proxy) {
          proxy.on("proxyReq", (out, req) => {
            if (req.headers.origin && req.headers.origin === "http://" + req.headers.host) {
              out.setHeader("Origin", "http://127.0.0.1:4310");
            }
          });
        },
      },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
}));
