import "./env.js";

import { loadConfig } from "./config.js";
import { createPool } from "./database.js";
import { createAuthServer } from "./server.js";

const config = loadConfig();
const pool = createPool(config.databaseUrl);
pool.on("error", () =>
  console.error(JSON.stringify({ event: "database.connection_error" }))
);
const server = createAuthServer(pool, config);
server.listen(config.port, config.host, () =>
  console.log(
    JSON.stringify({ event: "listening", host: config.host, port: config.port })
  )
);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close(() => {
      pool
        .end()
        .then(() => process.exit(0))
        .catch(() => process.exit(1));
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
