import type { ApiError } from "./client";

function waitingTime(seconds: number) {
  if (seconds < 60) return seconds <= 1 ? "a second" : `${seconds} seconds`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return minutes === 1 ? "a minute" : `${minutes} minutes`;
  const hours = Math.ceil(minutes / 60);
  return hours === 1 ? "an hour" : `${hours} hours`;
}

/** The backend writes short messages without a final period. */
export function asSentence(message: string) {
  return /[.!?]$/.test(message) ? message : `${message}.`;
}

/** What to tell the person when a request fails. */
export function describeError(error: ApiError) {
  if (error.status === 429) {
    const wait = error.retryAfterSeconds;
    return `Too many attempts. Try again in ${wait ? waitingTime(wait) : "a few minutes"}.`;
  }
  if (error.code === "email_unavailable") {
    return "We cannot send email at the moment, so nothing was changed. Please try again later.";
  }
  if (error.status === 503) {
    return "Reach Copilot is not available at the moment. Please try again in a few minutes.";
  }
  return asSentence(error.message);
}
