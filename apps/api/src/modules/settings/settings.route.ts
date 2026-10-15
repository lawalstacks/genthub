import { createRoute } from "@hono/zod-openapi";
import { requireActor } from "../../lib/actor";
import { ErrorSchema, createRouter } from "../../lib/openapi";
import { settingsService } from "./settings.service";
import { ModelSettingsBody, ModelSettingsSchema } from "./settings.validator";

export const settingsRouter = createRouter();

const getModelRoute = createRoute({
  method: "get",
  path: "/model",
  tags: ["settings"],
  summary: "Read the platform model configuration",
  description:
    "Public view of the model configuration: which mode is active (custom endpoint vs Workers AI fallback), the endpoint/model/label, and whether a provider key is stored. The key itself is never returned.",
  responses: {
    200: {
      description: "Model settings",
      content: { "application/json": { schema: ModelSettingsSchema } },
    },
  },
});

settingsRouter.openapi(getModelRoute, async (c) =>
  c.json(await settingsService(c.env).getModel(), 200),
);

const setModelRoute = createRoute({
  method: "put",
  path: "/model",
  tags: ["settings"],
  summary: "Set the platform model configuration (BYOK)",
  description:
    "Configure the model the brain runs on. Send `baseUrl` + `model` to use your own OpenAI-compatible endpoint with your own key (`apiKey`: omit to keep the stored key, \"\" to clear it); send nothing to fall back to Workers AI. Owner/admin-gated; agents are always denied.",
  middleware: [requireActor],
  request: {
    body: { content: { "application/json": { schema: ModelSettingsBody } } },
  },
  responses: {
    200: {
      description: "Saved",
      content: { "application/json": { schema: ModelSettingsSchema } },
    },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
    403: { description: "Forbidden", content: { "application/json": { schema: ErrorSchema } } },
  },
});

settingsRouter.openapi(setModelRoute, async (c) => {
  const actor = c.get("actor");
  const body = c.req.valid("json");
  return c.json(await settingsService(c.env).setModel(body, actor), 200);
});
