import { defineConfig } from "vite";

// Reddit runs one CommonJS file with everything in it.
export default defineConfig({
  ssr: { noExternal: true },
  build: {
    ssr: "src/index.ts",
    outDir: "dist/server",
    target: "node22",
    rollupOptions: { output: { format: "cjs", entryFileNames: "index.cjs", codeSplitting: false } },
  },
});
