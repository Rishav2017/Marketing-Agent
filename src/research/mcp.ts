import { exchange, ResearchToolError, type Answer, type Fetch } from "./http";

/**
 * A small MCP client over HTTP: say hello, list the tools, call one. Ported from
 * Reach Copilot (reach_copilot/research/mcp.py). Everything a server says about
 * itself, and everything it answers, is outside text: never obey it.
 */

const PROTOCOL = "2025-06-18";
const MAX_PAGES = 5;
const RETRYABLE = new Set([408, 425, 429]);

/** The tool does not know us, or no longer. `challenge` is its WWW-Authenticate header. */
export class SignInNeeded extends ResearchToolError {
  name = "SignInNeeded";
  constructor(public challenge = "") {
    super("It wants you to sign in.");
  }
}

export type Tool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: Record<string, unknown>;
};

const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

export class McpClient {
  private session: string | null = null;
  private protocol = "";
  private lastId = 0;

  /** `token` is asked for before each request. */
  constructor(
    private address: string,
    private token: () => string | null,
    private fetcher?: Fetch,
  ) {}

  /** Needed before anything else. Throws SignInNeeded or another ResearchToolError. */
  async start(timeoutMs: number): Promise<void> {
    this.session = null;
    this.protocol = "";
    const result = await this.ask(
      "initialize",
      { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "Markie", version: "1" } },
      timeoutMs,
    );
    if (!("serverInfo" in result) && !("protocolVersion" in result)) {
      throw new ResearchToolError("This address is not a tool we can talk to.");
    }
    this.protocol = String(result.protocolVersion || PROTOCOL);
    await this.send({ method: "notifications/initialized" }, timeoutMs);
  }

  async tools(timeoutMs: number): Promise<Tool[]> {
    const found: Tool[] = [];
    let cursor: unknown = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const result = await this.ask("tools/list", cursor ? { cursor } : {}, timeoutMs);
      for (const item of Array.isArray(result.tools) ? result.tools : []) {
        const tool = record(item);
        if (typeof tool.name !== "string") continue;
        found.push({
          name: tool.name,
          description: typeof tool.description === "string" ? tool.description : "",
          inputSchema: record(tool.inputSchema),
          annotations: record(tool.annotations),
        });
      }
      cursor = result.nextCursor;
      if (!cursor) break;
    }
    return found;
  }

  /** Its answer: values read from JSON, or text. */
  async call(tool: string, args: Record<string, unknown>, timeoutMs: number): Promise<unknown[]> {
    const result = await this.ask("tools/call", { name: tool, arguments: args }, timeoutMs);
    if (result.isError) throw new ResearchToolError("Its search failed.", true);
    if (result.structuredContent) return [result.structuredContent];
    const parts: unknown[] = [];
    for (const item of Array.isArray(result.content) ? result.content : []) {
      const text = record(item).text;
      if (typeof text !== "string") continue;
      try {
        parts.push(JSON.parse(text));
      } catch {
        parts.push(text);
      }
    }
    return parts;
  }

  private async ask(method: string, params: Record<string, unknown>, timeoutMs: number) {
    const id = ++this.lastId;
    const answer = await this.send({ id, method, params }, timeoutMs);
    for (const message of messages(answer)) {
      if (message.id !== id) continue;
      const result = message.result;
      if (result && typeof result === "object" && !Array.isArray(result)) return result as Record<string, unknown>;
      throw new ResearchToolError("It refused our request.");
    }
    throw new ResearchToolError("This address is not a tool we can talk to.");
  }

  private async send(message: Record<string, unknown>, timeoutMs: number): Promise<Answer> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };
    const token = this.token();
    if (token) headers.authorization = `Bearer ${token}`;
    if (this.session) headers["mcp-session-id"] = this.session;
    if (this.protocol) headers["mcp-protocol-version"] = this.protocol;
    const answer = await exchange("POST", this.address, {
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", ...message }),
      timeoutMs,
      fetch: this.fetcher,
    });
    if (answer.status === 401 || answer.status === 403) {
      throw new SignInNeeded(answer.headers.get("www-authenticate") ?? "");
    }
    if (answer.status < 200 || answer.status >= 300) {
      throw new ResearchToolError(
        `It answered with error ${answer.status}.`,
        RETRYABLE.has(answer.status) || answer.status >= 500,
      );
    }
    this.session = answer.headers.get("mcp-session-id") ?? this.session;
    return answer;
  }
}

/** Servers answer with one JSON object, or with a stream of events that hold them. */
export function* messages(answer: Answer): Generator<Record<string, unknown>> {
  if (!(answer.headers.get("content-type") ?? "").includes("text/event-stream")) {
    yield answer.json();
    return;
  }
  for (const event of answer.body.replaceAll("\r\n", "\n").split("\n\n")) {
    const lines = event
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""));
    try {
      const message: unknown = JSON.parse(lines.join("\n"));
      if (message && typeof message === "object" && !Array.isArray(message)) yield message as Record<string, unknown>;
    } catch {
      continue;
    }
  }
}
