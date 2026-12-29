import { SpanStatusCode, trace } from "@opentelemetry/api";

const tracer = trace.getTracer("markie.seo-article");

/** One span per pipeline node. Attributes are ids and counters only. */
export async function traceNode<T>(
  node: string,
  attrs: Record<string, string | number | boolean>,
  fn: (setAttrs: (more: Record<string, string | number | boolean>) => void) => Promise<T>,
): Promise<T> {
  return tracer.startActiveSpan(`node.${node}`, { attributes: attrs }, async (span) => {
    try {
      return await fn((more) => span.setAttributes(more));
    } catch (err) {
      span.setStatus({ code: SpanStatusCode.ERROR, message: (err as Error).message });
      throw err;
    } finally {
      span.end();
    }
  });
}
