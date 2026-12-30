/** Only the public demo is built with this. See demo-site/README.md. */
export const isDemoSite = () => process.env.NEXT_PUBLIC_DEMO_SITE === "1";
