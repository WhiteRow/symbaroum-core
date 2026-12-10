import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const pollingWatch = {
  watcher: { usePolling: true, pollInterval: 300 },
  // Vite 8.4 also forwards legacy chokidar options to the Rolldown watcher.
  chokidar: { usePolling: true, interval: 300 },
};

export default defineConfig(({ mode }) => ({
  base: "./",
  publicDir: false,
  test: { include: ["tests/**/*.test.ts", "src/**/*.test.ts"] },
  build: {
    lib: {
      entry: fileURLToPath(new URL("./src/main.ts", import.meta.url)),
      formats: ["es"],
      fileName: () => "main.js",
    },
    target: "es2022",
    sourcemap: mode === "development",
    minify: mode !== "development",
    watch: mode === "development" && process.env.ROS_CORE_WATCH_POLL === "1"
      ? pollingWatch
      : undefined,
  },
}));
