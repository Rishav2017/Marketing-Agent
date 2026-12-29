import { PageFrame } from "@/components/page-frame";

export default function AuthLayout({ children }: LayoutProps<"/">) {
  return <PageFrame>{children}</PageFrame>;
}
