import type { Metadata } from "next";
import { StyleExamples } from "./style-examples";

export const metadata: Metadata = { title: "Style examples" };

export default function StyleExamplesPage() {
  return <StyleExamples />;
}
