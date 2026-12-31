import { app } from "./app";
const port = Number(process.env.PORT || 4180);
app.listen(port, process.env.BIND || "127.0.0.1", () =>
  console.log("Astra listening on port " + port),
);
