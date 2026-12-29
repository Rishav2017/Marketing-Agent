import { SettingsFrame } from "./settings-frame";

export default function SettingsLayout({
  children,
}: LayoutProps<"/organizations/[organizationId]/settings">) {
  return <SettingsFrame>{children}</SettingsFrame>;
}
