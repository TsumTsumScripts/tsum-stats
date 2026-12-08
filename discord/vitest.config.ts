// The Worker's tests run inside workerd (Miniflare) with wrangler.jsonc's bindings, but with a
// public key whose private half the tests hold (test/index.test.ts signs every request with it).
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: { bindings: { DISCORD_PUBLIC_KEY: "set-by-the-tests" } },
    }),
  ],
});
