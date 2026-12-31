import { once } from "node:events";
export default async function setup() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !new URL(url).pathname.endsWith("_test"))
    throw Error(
      "Set TEST_DATABASE_URL to a disposable MySQL database ending in _test",
    );
  process.env.DATABASE_URL = url;
  process.env.NODE_ENV = "test";
  const { app } = await import("../apps/api/app");
  const { pool } = await import("../apps/api/db");
  const { seed } = await import("../database/seed");
  await seed();
  const server = app.listen(Number(process.env.E2E_PORT || 4182), "127.0.0.1");
  await once(server, "listening");
  return async () => {
    server.close();
    await pool.end();
  };
}
