import { Readable } from "node:stream";
import { context, reddit, redis } from "@devvit/web/server";
import { createDevvitTest } from "@devvit/test/server/vitest";
import { beforeEach, describe, expect, vi } from "vitest";
import config from "../devvit.json";
import { handle } from "../src/server";
import example from "./answers.example.json";

const it = createDevvitTest({
  subredditName: "AcmeHelp",
  subredditId: "t5_acme",
  settings: { minimumMatch: 85, repliesPerHour: 4 },
});

let rights: string[];
let submit: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  rights = ["all"];
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(reddit, "getUserById").mockImplementation(
    async () => ({ getModPermissionsForSubreddit: async () => rights }) as never,
  );
  submit = vi.spyOn(reddit, "submitComment").mockImplementation(async () => ({ id: "t1_reply" }) as never);
});

async function call(url: string, body: object = {}, method = "POST"): Promise<any> {
  const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { url, method });
  const response = { status: 0, text: "", writeHead(status: number) { this.status = status; }, end(text: string) { this.text = text; } };
  await handle(request as never, response as never);
  return { status: response.status, ...JSON.parse(response.text) };
}

async function load(answers: object = example) {
  await call("/internal/form/load", { text: JSON.stringify(answers) });
  await call("/internal/form/accept", { read: true });
}

async function startWithAnswers() {
  await load();
  await call("/internal/menu/start");
}

const post = (id: string, title = "How do I export my invoices?", changes = {}) =>
  call("/internal/on-post-create", {
    post: { id: `t3_${id}`, title, selftext: "", subredditId: "t5_acme", ...changes },
    author: { name: "someone" },
  });

const comment = (id: string, body: string, name = "someone") =>
  call("/internal/on-comment-create", {
    comment: { id: `t1_${id}`, postId: "t3_1", body, subredditId: "t5_acme" },
    author: { name },
  });

async function log() {
  const { showForm } = await call("/internal/menu/log");
  const [waiting, answered] = showForm.form.fields.map((field: any) => field.defaultValue);
  return { waiting, answered };
}

describe("answering", () => {
  it("posts the approved words and says it is an app, and whose", async () => {
    await startWithAnswers();
    await post("1");
    expect(submit).toHaveBeenCalledTimes(1);
    const [{ id, text, runAs }] = submit.mock.calls[0] as any;
    expect([id, runAs]).toEqual(["t3_1", "APP"]);
    expect(text.startsWith(`${example.faqs[0]!.answer}\n\n---\n\n`)).toBe(true);
    expect(text).toContain("I am an app, not a person, and Acme runs me here.");
    expect((await log()).answered).toContain("100%: How do I export my invoices?");
  });

  it("does nothing until a moderator starts it", async () => {
    await load();
    await post("1");
    expect(submit).not.toHaveBeenCalled();
    expect((await call("/internal/menu/log")).showForm.form.description).toContain("paused");
  });

  it("leaves an unknown question to a moderator", async () => {
    await startWithAnswers();
    await post("1", "How do I invite my colleague?");
    expect(submit).not.toHaveBeenCalled();
    expect((await log()).waiting).toContain(
      "no approved question is close enough\nhttps://www.reddit.com/comments/1/",
    );
  });

  it("answers one post once, even when Reddit reports it twice", async () => {
    await startWithAnswers();
    await Promise.all([post("1"), post("1")]);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("answers comments only when they call it by name", async () => {
    const name = context.appSlug;
    await startWithAnswers();
    await comment("1", "How do I reset my password?");
    await comment("2", `u/${name}-other How do I reset my password?`);
    await comment("3", `u/${name} How do I reset my password?`, name);
    expect(submit).not.toHaveBeenCalled();
    await comment("4", `Hey u/${name}, how do I reset my password`);
    expect(submit).toHaveBeenCalledTimes(1);
    expect((submit.mock.calls[0] as any)[0].id).toBe("t1_4");
  });

  it("never acts outside its subreddit", async () => {
    await startWithAnswers();
    await post("1", undefined, { subredditId: "t5_other" });
    expect(submit).not.toHaveBeenCalled();
    expect((await log()).waiting).toBe("None");
  });
});

describe("limits", () => {
  it("stops at the hourly limit and leaves the rest to a moderator", async () => {
    await startWithAnswers();
    for (const id of ["1", "2", "3", "4", "5"]) await post(id);
    expect(submit).toHaveBeenCalledTimes(4);
    expect((await log()).waiting).toContain("hourly limit");
  });

  it("answers at most three times in one thread", async () => {
    await startWithAnswers();
    for (const id of ["1", "2", "3", "4"]) {
      await comment(id, `u/${context.appSlug} how do I reset my password?`);
    }
    expect(submit).toHaveBeenCalledTimes(3);
    expect((await log()).waiting).toContain("three times in this thread");
  });

  it("leaves a question to a moderator when posting fails, without trying again", async () => {
    submit.mockRejectedValue(new Error("no"));
    await startWithAnswers();
    await post("1");
    await post("1");
    expect(submit).toHaveBeenCalledTimes(1);
    expect((await log()).waiting).toContain("could not be posted");
  });
});

describe("moderators", () => {
  it("pauses at once and goes on later", async () => {
    await startWithAnswers();
    rights = ["posts"];
    await call("/internal/menu/pause");
    await post("1");
    expect(submit).not.toHaveBeenCalled();
    rights = ["config"];
    await call("/internal/menu/start");
    await post("2");
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("refuses everyone else", async () => {
    await startWithAnswers();
    rights = [];
    for (const path of ["menu/pause", "menu/start", "menu/load", "menu/log", "form/load", "form/accept"]) {
      const { showToast, showForm } = await call(`/internal/${path}`, { read: true });
      expect([showToast, showForm]).toEqual(["Your moderator rights do not allow this.", undefined]);
    }
    await post("1");
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("uses new answers only after they were read", async () => {
    await load();
    const changed = structuredClone(example);
    changed.faqs[0]!.answer = "New words.";
    const { showForm } = await call("/internal/form/load", { text: JSON.stringify(changed) });
    expect(showForm.form.fields[0].defaultValue).toContain("New words.");
    await call("/internal/form/accept", { read: false, preview: "Edited by hand" });
    await call("/internal/menu/start");
    await post("1");
    expect((submit.mock.calls[0] as any)[0].text).toContain("Open Billing");
    await call("/internal/form/accept", { read: true });
    await post("2");
    expect((submit.mock.calls[1] as any)[0].text).toContain("New words.");
  });

  it.for([
    ["cut off", "{"],
    ["another subreddit", JSON.stringify({ ...example, subreddit: "other" })],
    ["another format", JSON.stringify({ ...example, format: "x" })],
    ["a link", JSON.stringify({ ...example, faqs: [{ ...example.faqs[0], answer: "See https://acme.com" }] })],
    ["a username", JSON.stringify({ ...example, faqs: [{ ...example.faqs[0], answer: "Ask u/ann" }] })],
    ["nothing", JSON.stringify({ ...example, faqs: [] })],
  ] as const)("refuses answers with %s", async ([, text]) => {
    const { showForm } = await call("/internal/form/load", { text });
    expect(showForm.name).toBe("loadAnswers");
    expect(showForm.form.description).not.toContain("They replace");
  });

  it("checks the settings", async () => {
    const check = (name: string, value: unknown) => call(`/internal/settings/${name}`, { value });
    expect(await check("minimum-match", 70)).toMatchObject({ success: true });
    expect(await check("minimum-match", 69)).toMatchObject({ success: false });
    expect(await check("replies-per-hour", 21)).toMatchObject({ success: false });
  });
});

describe("data", () => {
  it("stores no text and no name", async () => {
    await startWithAnswers();
    await post("1", "How do I invite Rumpelstiltskin?");
    const entry = await redis.get("entry:t3_1");
    expect(JSON.parse(entry!)).toEqual({
      id: "t3_1",
      postId: "t3_1",
      at: expect.any(Number),
      waiting: "no_close_match",
    });
    expect(await redis.expireTime("entry:t3_1")).toBeGreaterThan(0);
  });

  it("forgets deleted posts with their comments", async () => {
    await startWithAnswers();
    await post("1");
    await comment("1", `u/${context.appSlug} who are you?`);
    await comment("2", `u/${context.appSlug} who are they?`);
    await call("/internal/on-comment-delete", { commentId: "t1_1" });
    expect((await log()).waiting).not.toContain("/_/1/");
    expect((await log()).waiting).toContain("/_/2/");
    await call("/internal/on-post-delete", { postId: "t3_1" });
    expect(await log()).toEqual({ waiting: "None", answered: "None" });
  });
});

describe("devvit.json", () => {
  it("cannot reach other servers or act as a user", () => {
    expect(config.permissions).toEqual({
      http: { enable: false },
      redis: true,
      reddit: { enable: true, scope: "user", asUser: [] },
    });
  });

  it("names only addresses that exist", async () => {
    const paths = [
      ...Object.values(config.triggers),
      ...config.menu.items.map(({ endpoint }) => endpoint),
      ...Object.values(config.forms),
      ...Object.values(config.settings.subreddit).map(({ validationEndpoint }) => validationEndpoint),
    ];
    for (const path of paths) expect([path, (await call(path)).status]).toEqual([path, 200]);
    expect((await call("/internal/menu/log", {}, "GET")).status).toBe(404);
    expect((await call("/api/log")).status).toBe(404);
  });
});
