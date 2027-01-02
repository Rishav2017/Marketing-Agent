import { X_LINK } from "./count";

/**
 * What X changes in a text it stores: every link becomes a t.co address, and "&", "<" and ">"
 * come back as HTML entities. Both sides are brought to the same form before they are compared.
 */
const LINK = "\u0001";
const entities = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** Undoes only what X is known to change: links, entities, spacing. */
export const strictX = (text: string) => entities(text.normalize("NFC")).replace(X_LINK, ` ${LINK} `).replace(/\s+/g, " ").trim();
/** Also drops links, case and punctuation: for a likeness a person confirms, never for certainty. */
export const looseX = (text: string) => strictX(text).replaceAll(LINK, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
