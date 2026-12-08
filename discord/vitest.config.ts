// The Worker's tests run inside workerd (Miniflare) with wrangler.jsonc's bindings, so the real
// public key is checked there too; the signing tests swap in a key pair they make. GLOBAL (the
// global site's Worker) isn't run here: it answers 503, and the tests that need it pass a stub
// of their own (test/index.test.ts).
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: { serviceBindings: { GLOBAL: () => new Response("not in the tests", { status: 503 }) } },
    }),
  ],
});
