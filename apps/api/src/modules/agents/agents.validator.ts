import { z } from "@hono/zod-openapi";

export const AgentSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    trustTier: z.number(),
    tokenPrefix: z.string().nullable().openapi({
      description: "Non-secret display label for a configured credential, or null.",
    }),
    createdAt: z.number(),
  })
  .openapi("Agent");

export const CreateAgentBody = z
  .object({
    id: z
      .string()
      .min(1)
      .optional()
      .openapi({ description: "Stable agent id. Generated when omitted." }),
    name: z.string().min(1).openapi({ example: "architect-agent" }),
    trustTier: z
      .number()
      .int()
      .min(0)
      .max(3)
      .optional()
      .openapi({ description: "0 = untrusted … 3 = trusted. Defaults to 0." }),
  })
  .openapi("CreateAgentInput");

export const CreatedAgentSchema = z
  .object({
    agent: AgentSchema,
    token: z
      .string()
      .optional()
      .openapi({
        description:
          "Bearer credential, returned exactly once when the agent first gets a token.",
      }),
  })
  .openapi("CreatedAgent");

export const AgentListSchema = z.object({ agents: z.array(AgentSchema) }).openapi("AgentList");

export const AgentIdParam = z.object({
  id: z.string().openapi({ param: { name: "id", in: "path" } }),
});

export const MintedTokenSchema = z
  .object({
    token: z.string().openapi({ description: "Bearer credential — store it now; never shown again." }),
    prefix: z.string(),
    agent: AgentSchema,
  })
  .openapi("MintedAgentToken");

export const AgentListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional().openapi({
    param: { name: "limit", in: "query" },
    example: 100,
  }),
});
