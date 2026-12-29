import type { NodeUsage } from "../schemas";

export function usageOfCall(result: {
  usage: { inputTokens?: number; outputTokens?: number };
}): NodeUsage {
  return {
    modelSteps: 1,
    inputTokens: result.usage.inputTokens ?? 0,
    outputTokens: result.usage.outputTokens ?? 0,
  };
}
