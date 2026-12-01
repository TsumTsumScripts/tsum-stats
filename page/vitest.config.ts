// The Worker's tests run inside workerd (Miniflare) with wrangler.jsonc's bindings; Companion is
// a stub of globalThis.fetch (test/index.test.ts).
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: { bindings: { PUBLIC_PAGES_KEY: "test-key", COMPANION_API: "https://companion.test" } },
    }),
  ],
});
