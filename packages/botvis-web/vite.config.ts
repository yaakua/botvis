import "vite-plus/test/config";
import * as NodeURL from "node:url";
import { defineConfig } from "vite-plus";

export default defineConfig({
  resolve: {
    alias: {
      "~": NodeURL.fileURLToPath(new URL("../../apps/web/src", import.meta.url)),
      "@botvis/contracts": NodeURL.fileURLToPath(
        new URL("../botvis-contracts/src/index.ts", import.meta.url),
      ),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    alias: [
      {
        find: /^gt-react$/,
        replacement: NodeURL.fileURLToPath(
          new URL("../../apps/web/node_modules/gt-react/dist/index.client.mjs", import.meta.url),
        ),
      },
    ],
    hookTimeout: 60_000,
    testTimeout: 60_000,
  },
});
