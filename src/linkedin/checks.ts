import { checkPost as check } from "../social/checks";
import type { PostSource } from "../social/draft";
import { LINKEDIN } from "./channel";

export { sourceText } from "../social/checks";
/** Things a person should look at before posting on LinkedIn, found by rules, not by a model. */
export const checkPost = (body: string, source: PostSource) => check(LINKEDIN, body, source);
