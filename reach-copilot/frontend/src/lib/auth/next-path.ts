const BASE = "http://this-site.invalid";
// Going back to these after signing in would lead nowhere.
const SIGNED_OUT_PAGES = /^\/(sign-in|sign-up)\/?$/;

/**
 * Where to go after signing in. Anyone can write a link with `next` in it, so only a path on
 * this site is accepted. The browser's own URL parser decides, because it treats "/\" and
 * "/<tab>/" like "//", which would leave the site.
 */
export function safeNextPath(next: string | null): string {
  if (!next?.startsWith("/")) return "/";
  let url: URL;
  try {
    url = new URL(next, BASE);
  } catch {
    return "/";
  }
  // "/.//example.com" stays on the site here, but its path would leave it when used.
  if (url.origin !== BASE || url.pathname.startsWith("//")) return "/";
  if (SIGNED_OUT_PAGES.test(url.pathname)) return "/";
  return url.pathname + url.search + url.hash;
}

export function signInPath(next: string) {
  return next === "/" ? "/sign-in" : `/sign-in?next=${encodeURIComponent(next)}`;
}
