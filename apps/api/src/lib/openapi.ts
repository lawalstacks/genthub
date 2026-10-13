import { OpenAPIHono, z } from "@hono/zod-openapi";
import type { AppVariables } from "./actor";

export type AppBindings = { Bindings: Env; Variables: AppVariables };

/** Shared error envelope for OpenAPI response definitions. */
export const ErrorSchema = z.object({ error: z.string() }).openapi("Error");

/**
 * Every module router is an OpenAPIHono so its routes automatically land in the
 * shared OpenAPI document, which Scalar renders at `/reference`.
 *
 * The `defaultHook` turns any Zod validation failure into a consistent 400 with
 * the failing paths — so modules never hand-roll request validation.
 */
export function createRouter() {
  return new OpenAPIHono<AppBindings>({
    defaultHook: (result, c) => {
      if (!result.success) {
        return c.json(
          {
            error: "validation_error",
            issues: result.error.issues.map((issue) => ({
              path: issue.path.join("."),
              message: issue.message,
            })),
          },
          400,
        );
      }
    },
  });
}

export type AppRouter = ReturnType<typeof createRouter>;
