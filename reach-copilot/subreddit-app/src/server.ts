/** Connects Reddit's calls to the code. Only Reddit can reach addresses under /internal/. */
import type { IncomingMessage, ServerResponse } from "node:http";
import type {
  OnCommentCreateRequest,
  OnCommentDeleteRequest,
  OnPostCreateRequest,
  OnPostDeleteRequest,
  SettingsValidationRequest,
  SettingsValidationResponse,
} from "@devvit/web/shared";
import { acceptAnswers, askForAnswers, checkAnswers, pause, showLog, start } from "./moderators";
import { isAllowed, MINIMUM_MATCH, onComment, onPost, REPLIES_PER_HOUR } from "./reply";
import { forget } from "./store";

type Handler = (body: never) => Promise<object | void>;

const HANDLERS: Record<string, Handler> = {
  "/internal/on-post-create": async ({ post, author }: OnPostCreateRequest) => {
    if (post && author) await onPost({ ...post, authorName: author.name });
  },
  "/internal/on-comment-create": async ({ comment, author }: OnCommentCreateRequest) => {
    if (comment && author) await onComment({ ...comment, authorName: author.name });
  },
  "/internal/on-post-delete": ({ postId }: OnPostDeleteRequest) => forget(postId),
  "/internal/on-comment-delete": ({ commentId }: OnCommentDeleteRequest) => forget(commentId),
  "/internal/menu/pause": () => pause(),
  "/internal/menu/start": () => start(),
  "/internal/menu/load": () => askForAnswers(),
  "/internal/menu/log": () => showLog(),
  "/internal/form/load": ({ text }: { text?: unknown }) => checkAnswers(text),
  "/internal/form/accept": ({ read }: { read?: unknown }) => acceptAnswers(read),
  "/internal/form/log": async () => {},
  "/internal/settings/minimum-match": async (body: SettingsValidationRequest<number>) =>
    checkNumber(body.value, MINIMUM_MATCH),
  "/internal/settings/replies-per-hour": async (body: SettingsValidationRequest<number>) =>
    checkNumber(body.value, REPLIES_PER_HOUR),
};

function checkNumber(value: unknown, range: typeof MINIMUM_MATCH): SettingsValidationResponse {
  if (isAllowed(value, range)) return { success: true };
  return {
    success: false,
    error: `Enter a whole number from ${range.lowest} to ${range.highest}.`,
  };
}

export async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const handler = HANDLERS[request.url ?? ""];
  if (!handler || request.method !== "POST") return send(response, 404, {});
  try {
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part as Buffer);
    const body = JSON.parse(Buffer.concat(parts).toString() || "{}") as never;
    send(response, 200, (await handler(body)) ?? {});
  } catch (error) {
    // Without the message, which could repeat what someone wrote.
    console.error("Failed", request.url, error instanceof Error ? error.name : "");
    send(response, 500, {});
  }
}

function send(response: ServerResponse, status: number, body: object): void {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}
