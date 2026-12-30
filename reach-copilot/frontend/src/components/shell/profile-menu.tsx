"use client";

import { CircleUser, Keyboard, LoaderCircle, LogOut, Moon, Sun } from "lucide-react";
import { useState } from "react";
import { useSignOut } from "@/components/auth/use-sign-out";
import { DropdownMenu, MenuItem, MenuSection, MenuSeparator } from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import { useSession } from "@/lib/auth/session";
import { setTheme, useTheme } from "@/lib/theme";
import { useShortcuts } from "./shortcuts";
import { ShortcutsDialog } from "./shortcuts-dialog";

export function ProfileMenu() {
  const email = useSession().data?.email;
  const dark = useTheme() === "dark";
  const { leaving, leave } = useSignOut();
  const [showsShortcuts, setShowsShortcuts] = useState(false);
  useShortcuts(() => setShowsShortcuts(true));

  return (
    <>
      <DropdownMenu
        align="end"
        trigger={
          <IconButton
            label={`Your account, ${email}`}
            aria-busy={leaving || undefined}
            icon={
              leaving ? (
                <LoaderCircle aria-hidden className="animate-spin" />
              ) : (
                <CircleUser aria-hidden />
              )
            }
          />
        }
      >
        <MenuSection label={<>Signed in as {email}</>}>
          <MenuItem
            icon={dark ? <Sun aria-hidden /> : <Moon aria-hidden />}
            onClick={() => setTheme(dark ? "light" : "dark")}
          >
            {dark ? "Use light theme" : "Use dark theme"}
          </MenuItem>
          <MenuItem icon={<Keyboard aria-hidden />} onClick={() => setShowsShortcuts(true)}>
            Keyboard shortcuts
          </MenuItem>
        </MenuSection>
        <MenuSeparator />
        <MenuItem icon={<LogOut aria-hidden />} disabled={leaving} onClick={() => void leave()}>
          Sign out
        </MenuItem>
      </DropdownMenu>
      <ShortcutsDialog open={showsShortcuts} onOpenChange={setShowsShortcuts} />
    </>
  );
}
