import { z } from "@hono/zod-openapi";

export const AgentSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    trustTier: z.number(),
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

export const CreatedAgentSchema = z.object({ agent: AgentSchema }).openapi("CreatedAgent");

export const AgentListSchema = z.object({ agents: z.array(AgentSchema) }).openapi("AgentList");

export const AgentListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional().openapi({
    param: { name: "limit", in: "query" },
    example: 100,
  }),
});
