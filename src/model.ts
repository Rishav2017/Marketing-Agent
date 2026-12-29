import { createAnthropic } from "@ai-sdk/anthropic";
import type { LanguageModel } from "ai";
import type { Env } from "./env";
import { createClaudeCodeModel } from "./model-claude-code";
import { createFakeModel } from "./model-fake";

/** Model is chosen by env. Add a provider here to make it selectable. */
export function createModel(e: Env): LanguageModel {
  switch (e.MARKIE_MODEL_PROVIDER) {
    case "anthropic":
      return createAnthropic({ apiKey: e.ANTHROPIC_API_KEY })(e.MARKIE_MODEL_ID ?? "claude-sonnet-5-6");
    case "claudecode":
      return createClaudeCodeModel({ modelId: e.MARKIE_MODEL_ID, bin: e.MARKIE_CLAUDE_CODE_BIN });
    case "fake":
      return createFakeModel();
  }
}
