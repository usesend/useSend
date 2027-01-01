import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import tsconfigPaths from "vite-tsconfig-paths";

export default defineConfig({
  plugins: [tsconfigPaths()],
  resolve: {
    // Tests use the SDK's source, so they don't need a built package.
    alias: {
      "usesend-js": fileURLToPath(
        new URL("../../packages/sdk/index.ts", import.meta.url),
      ),
    },
  },
  test: {
    // Transform the bubble menu's CJS tippy import like the dashboard bundler.
    server: { deps: { inline: [/@tiptap\/(react|extension-bubble-menu)/] } },
    environment: "node",
    globals: true,
    setupFiles: [
      "./src/test/setup/setup-env.ts",
      "./src/test/setup/setup-tests.ts",
    ],
    clearMocks: true,
    restoreMocks: true,
    mockReset: true,
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      include: ["src/**/*.{ts,tsx}"],
      exclude: [
        "src/**/*.test.{ts,tsx}",
        "src/**/*.spec.{ts,tsx}",
        "src/test/**",
        "src/env.js",
      ],
    },
  },
});
