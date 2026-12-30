/**
 * Meta's recommendations for a single-image ad in Facebook Feed, from the Meta Ads Guide
 * (facebook.com/business/ads-guide/update/image): "Primary Text: 50-150 characters",
 * "Headline: 27 characters". They are recommendations: longer text is cut off, not refused.
 * What the agent writes is held to them. The guide gives no figure for the description.
 */
export const PRIMARY_RECOMMENDED = { min: 50, max: 150 };
export const HEADLINE_RECOMMENDED = 27;

/** Markie's own ceilings for what a person may type. Not Meta's figures. */
export const PRIMARY_MAX = 500;
export const HEADLINE_MAX = 60;
export const DESCRIPTION_MAX = 60;
/** The description the agent writes is kept to this. Markie's own figure. */
export const DESCRIPTION_WRITTEN = 30;

export const MAX_ADS = 3;

/** The button under the ad. Keys are values of Meta's call-to-action type enum (Marketing API, Ad Creative reference). */
export const CTAS = {
  LEARN_MORE: "Learn more",
  SIGN_UP: "Sign up",
  SHOP_NOW: "Shop now",
  DOWNLOAD: "Download",
  GET_OFFER: "Get offer",
  CONTACT_US: "Contact us",
} as const;
export type Cta = keyof typeof CTAS;
export const isCta = (v: unknown): v is Cta => typeof v === "string" && Object.hasOwn(CTAS, v);

/**
 * Where the ads may show. No EU countries yet: Meta requires the names of who pays for and who
 * benefits from an ad shown in the EU (`dsa_payor`, `dsa_beneficiary`), which Markie does not ask for.
 */
export const META_COUNTRIES = { US: "United States", GB: "United Kingdom", CA: "Canada", AU: "Australia", IN: "India" } as const;
export type MetaCountry = keyof typeof META_COUNTRIES;
export const isMetaCountry = (v: unknown): v is MetaCountry => typeof v === "string" && Object.hasOwn(META_COUNTRIES, v);

/**
 * The image, from the same guide: "File Type: JPG or PNG", "Minimum Width: 600 pixels", ratio 4:5
 * with "Aspect Ratio Tolerance: 3%". Meta allows 30MB; Markie keeps images to 8MB.
 */
export const IMAGE = { maxBytes: 8 * 1024 * 1024, minWidth: 600, ratio: 4 / 5, tolerance: 0.03 };
