import localFont from "next/font/local";

// The files come from an npm package, so builds need no network.
export const latin = localFont({
  src: "../../node_modules/@fontsource-variable/instrument-sans/files/instrument-sans-latin-wght-normal.woff2",
  weight: "400 700",
  variable: "--font-latin",
});

// Downloaded only when a page contains these letters, for example in a person's name.
export const latinExt = localFont({
  src: "../../node_modules/@fontsource-variable/instrument-sans/files/instrument-sans-latin-ext-wght-normal.woff2",
  weight: "400 700",
  variable: "--font-latin-ext",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    {
      prop: "unicode-range",
      value: "U+100-130, U+132-151, U+154-17E, U+1CD-1CE, U+218-21B, U+1E80-1E85, U+1E9E, U+1EF2-1EF3",
    },
  ],
});
