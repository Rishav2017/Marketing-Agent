/** Goes to a page outside the app, in this tab. In a file of its own so that tests can watch it. */
export function leaveFor(url: string) {
  window.location.assign(url);
}
