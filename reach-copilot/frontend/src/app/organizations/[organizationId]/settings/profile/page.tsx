import type { Metadata } from "next";
import { ProductProfile } from "./product-profile";

export const metadata: Metadata = { title: "Product profile" };

export default function ProductProfilePage() {
  return <ProductProfile />;
}
