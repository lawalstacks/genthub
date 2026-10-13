import { Hono } from "hono";
import { repos } from "./routes/repos";
import { tasksRouter } from "./routes/tasks";
import { changesRouter } from "./routes/changes";
import { VERSION } from "@genthub/core";

const app = new Hono<{ Bindings: Env }>().basePath("/v1");

app.get("/health", (c) =>
  c.json({ ok: true, service: "genthub", version: VERSION, time: Date.now() }),
);

app.route("/repos", repos);
app.route("/tasks", tasksRouter);
app.route("/changes", changesRouter);

app.notFound((c) => c.json({ error: "not_found" }, 404));
app.onError((err, c) => {
  console.error("unhandled error", err);
  return c.json({ error: "internal_error" }, 500);
});

export default app;