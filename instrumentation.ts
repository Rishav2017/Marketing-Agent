import { registerOTel } from "@vercel/otel";
import { OpenTelemetry } from "@ai-sdk/otel";
import { registerTelemetry } from "ai";

// Exports to whatever OTEL_EXPORTER_OTLP_* points at (Vercel sets this up in
// production). Node spans come from src/telemetry.ts, model spans from the AI SDK.
export function register() {
  registerOTel({ serviceName: "markie" });
  registerTelemetry(new OpenTelemetry());
}
