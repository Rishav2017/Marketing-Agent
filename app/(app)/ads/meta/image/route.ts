import { IMAGE } from "@/src/ads/meta/limits";
import { loadImage, saveImage } from "@/src/ads/meta/run";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const planOf = (request: Request) => new URL(request.url).searchParams.get("plan") ?? "";
/** Back to the plan, as a GET. A relative address, so it does not depend on how the app is reached. */
const back = (plan: string, query: string) => new Response(null, { status: 303, headers: { location: `/ads/meta?${UUID.test(plan) ? `plan=${plan}&` : ""}${query}` } });

/** The plan's image, shown only to the organisation that uploaded it. */
export async function GET(request: Request) {
  const { orgId } = await requireSession();
  const plan = planOf(request);
  if (!UUID.test(plan)) return new Response("Not found", { status: 404 });
  const image = await getDeps().db.withOrg(orgId, (tx) => loadImage(tx, plan));
  if (!image) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(image.bytes), {
    headers: {
      "content-type": image.mime,
      // Served as the type read from the bytes, and never guessed at by the browser.
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'",
      "cache-control": "private, no-store",
    },
  });
}

/**
 * A person uploads the image for a plan. A Route Handler, not a Server Action: Next.js limits a
 * Server Action's request body to 1MB by default (next.config `serverActions.bodySizeLimit`).
 */
export async function POST(request: Request) {
  const { orgId, email } = await requireSession();
  const plan = planOf(request);
  if (!UUID.test(plan)) return back("", "error=invalid-input");

  // Route Handlers have no built-in check that a form was sent from this site, so it is done here.
  const origin = request.headers.get("origin");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!origin || !URL.canParse(origin) || new URL(origin).host !== host) return new Response("Forbidden", { status: 403 });

  // Refused before the body is read when the browser says it is too large.
  if (Number(request.headers.get("content-length") ?? 0) > IMAGE.maxBytes + 64 * 1024) return back(plan, "error=image-too-large");
  let file: FormDataEntryValue | null;
  try {
    file = (await request.formData()).get("image");
  } catch {
    return back(plan, "error=image-not-image");
  }
  if (!(file instanceof File) || file.size === 0) return back(plan, "error=image-not-image");
  if (file.size > IMAGE.maxBytes) return back(plan, "error=image-too-large");

  const outcome = await getDeps().db.withOrg(orgId, async (tx) => saveImage(tx, orgId, plan, new Uint8Array(await file.arrayBuffer()), email));
  const errors = { "not-found": "invalid-input", locked: "locked", "too-large": "image-too-large", "not-image": "image-not-image", "too-small": "image-too-small" };
  return back(plan, outcome === "ok" ? "done=image" : `error=${errors[outcome]}`);
}
