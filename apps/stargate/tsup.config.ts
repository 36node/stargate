import { cp } from "node:fs/promises";

import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/main.ts", "src/migrate.ts", "src/import-legacy.ts"],
  format: ["esm"],
  platform: "node",
  target: "node24",
  clean: true,
  splitting: true,
  noExternal: [/./],
  // pg-native is an optional alternative driver; this service uses pure JS pg.
  external: ["pg-native"],
  banner: {
    js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
  },
  async onSuccess() {
    await cp("migrations", "dist/migrations", { recursive: true });
  },
});
