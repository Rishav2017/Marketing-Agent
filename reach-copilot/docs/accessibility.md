# Accessibility

The goal is WCAG 2.2 AA. This is our own check of December 2026, not a certificate.

## What was checked
- Every page with the demo data and with an empty organization, in light and dark, at 1280 pixels,
  at 640 (the same as 200% zoom) and at 320.
- With axe: its default rules and target size. Also that no page scrolls sideways.
- By pressing Tab through every page with a script: each stop has a name and a visible focus, none
  is covered or off screen, and nothing traps the focus. Not yet for the finished overview and the
  style examples, which arrived last.
- Menus, lists and dialogs of the demo pages: axe while open, focus moves in, Escape gives it back.
  The dialogs on the published replies and analytics pages were only checked by their own tests.
- Where the focus goes after saving, deleting, changing page and opening a page.
- That nothing moves when the system asks for reduced motion.
- By reading the code: headings, live messages, errors at their fields, and color never alone.
  Charts have a table with the same numbers.

All of it ran in Chromium.

## How it works
- `components/shell/keep-focus.tsx`: a new page starts at its content. When the focused button is
  deleted, hidden or disabled, the focus goes to the nearest heading.
- `lib/announce.tsx`: says when a job ends and how many results a search has. Toasts and form errors
  are announced by themselves.
- `lib/page-title.ts`: names the tab after a thread once its title is known.
- Keyboard shortcuts: `?` lists them. They do nothing while someone types or while a menu or dialog
  is open. The list, also in the profile menu, has a switch to turn them off, for this browser.

## Keeping it so
`e2e/accessibility.spec.ts` visits every page. `e2e/pages.ts` reads the list from `src/app`, so a new
page is checked by itself; only a new `[part]` of an address needs a value there.

## What remains
- A test with people who use a screen reader, and with VoiceOver, NVDA and TalkBack. None was done.
- Speech input, screen magnifiers, Windows high contrast, and Safari and Firefox.
- The Reply Studio with AI drafts, approval and publishing was checked in parts, with made-up answers.
- While a list of choices is open, axe can report `aria-hidden-focus` for a helper element of Base UI
  that holds the focus inside. It is not ours to change, and Escape works.
