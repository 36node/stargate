import { fileURLToPath } from "node:url";

import { config } from "dotenv";

// Resolve from the module, not pnpm's per-package working directory.
config({
  path:
    process.env.AUTH_ENV_FILE ??
    fileURLToPath(new URL("../../../.env", import.meta.url)),
});
