import { describe, expect, it } from "vitest";
import { extractWorkersAiText } from "../src/index";

/**
 * The runner reads Workers AI responses by hand (raw binding, no AI SDK), so
 * every output family must be pinned here. Production incident: run
 * 7190d384 failed with "empty response" because glm-4.7-flash answers in
 * chat-completion shape while the extractor only knew the llama shape.
 */
describe("runner — Workers AI response extraction", () => {
  it("reads the text-generation shape (llama family)", () => {
    expect(extractWorkersAiText({ response: "plan text" })).toBe("plan text");
    expect(extractWorkersAiText({ result: { response: "nested" } })).toBe("nested");
  });

  it("reads the chat-completion shape (glm family) — the run-7190d384 bug", () => {
    expect(
      extractWorkersAiText({
        id: "cmpl-1",
        object: "chat.completion",
        created: 1,
        model: "@cf/zai-org/glm-4.7-flash",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "chat plan" },
            finish_reason: "stop",
          },
        ],
      }),
    ).toBe("chat plan");
    // Same family, wrapped under `result` like the legacy shape.
    expect(
      extractWorkersAiText({
        result: { choices: [{ message: { content: "wrapped plan" } }] },
      }),
    ).toBe("wrapped plan");
  });

  it("never returns a reasoning model's monologue as the plan", () => {
    // Content + reasoning: the visible answer wins.
    expect(
      extractWorkersAiText({
        choices: [
          { message: { content: "visible answer", reasoning_content: "internal monologue" } },
        ],
      }),
    ).toBe("visible answer");
    // Reasoning only (no final answer): refuse — a monologue must never be
    // executed as the plan, so this reads as no text and fails loudly.
    expect(
      extractWorkersAiText({
        choices: [{ message: { reasoning_content: "internal monologue" } }],
      }),
    ).toBe("");
  });

  it("returns empty for shapes it does not recognize", () => {
    expect(extractWorkersAiText(undefined)).toBe("");
    expect(extractWorkersAiText(null)).toBe("");
    expect(extractWorkersAiText({})).toBe("");
    expect(extractWorkersAiText({ choices: [] })).toBe("");
    expect(extractWorkersAiText({ response: 42 })).toBe("");
  });
});
