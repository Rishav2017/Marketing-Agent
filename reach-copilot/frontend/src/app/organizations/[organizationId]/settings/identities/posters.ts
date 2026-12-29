import { z } from "zod";

export const posterSchema = z.object({
  id: z.string(),
  user_id: z.string().nullable(),
  name: z.string(),
  job_title: z.string().nullable(),
  reddit_username: z.string(),
  disclosure: z.string().nullable(),
  account: z
    .object({
      age_days: z.number().nullable(),
      karma: z.number().nullable(),
      entered_on: z.string(),
    })
    .nullable(),
  active: z.boolean(),
  // Why nobody can post as this now. The backend decides it.
  problem: z.object({ reason: z.string(), message: z.string() }).nullable(),
});

export type Poster = z.infer<typeof posterSchema>;

export const posterPage = z.object({ items: z.array(posterSchema), total: z.number() });
