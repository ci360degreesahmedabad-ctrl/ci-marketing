import { app } from "./app";
import { ensureSuperAdmin, productName } from "./auth";
const port = Number(process.env.PORT || 4180);
await ensureSuperAdmin().catch((e: Error) =>
  console.error("Super admin not set up: " + e.message),
);
app.listen(port, process.env.BIND || "127.0.0.1", () =>
  console.log(productName() + " listening on port " + port),
);
// For hosts that run a single process. The worker loops forever.
if (process.env.WORKER_IN_APP === "true") void import("./worker");
