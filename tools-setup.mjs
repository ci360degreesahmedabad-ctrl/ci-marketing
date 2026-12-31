import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
const secret = () => randomBytes(32).toString("hex");
writeFileSync(
  ".env",
  [
    "DEMO=true",
    "MYSQL_ROOT_PASSWORD=" + secret(),
    "MYSQL_PASSWORD=" + secret(),
    "",
  ].join("\n"),
  { flag: "wx", mode: 0o600 },
);
console.log("Created local demo settings. Outbound services disabled.");
