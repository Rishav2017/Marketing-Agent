import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { expect } from "@playwright/test";

const folder = path.resolve("test-results/emails");

interface Email {
  to: string;
  subject: string;
  body: string;
}

/** Emails sent to one address, oldest first. */
export async function emailsTo(address: string): Promise<Email[]> {
  const files = await readdir(folder).catch(() => []);
  const emails = await Promise.all(
    files
      .filter((name) => name.endsWith(".json"))
      .sort()
      .map(async (name) => JSON.parse(await readFile(path.join(folder, name), "utf8")) as Email),
  );
  return emails.filter(({ to }) => to === address);
}

type EmailPage = "verify-email" | "reset-password" | "invitation";

/** Waits until an address has received `count` emails, then returns the link in the last one. */
export async function linkFor(address: string, page: EmailPage, count = 1) {
  await expect.poll(async () => (await emailsTo(address)).length).toBe(count);
  const { body } = (await emailsTo(address))[count - 1];
  const link = body.match(new RegExp(`^http\\S+/${page}#token=\\S+$`, "m"));
  if (!link) throw new Error(`The email to ${address} has no ${page} link`);
  return link[0];
}
