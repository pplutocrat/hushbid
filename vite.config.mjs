import { defineConfig } from "vite";
import path from "node:path";

export default defineConfig({
  root: path.resolve(__dirname, "frontend"),
  base: "./",
  build: {
    outDir: path.resolve(__dirname, "web"),
    emptyOutDir: true,
    target: "es2022",
  },
  optimizeDeps: {
    exclude: ["@zama-fhe/sdk", "@fhevm/sdk"],
  },
});
