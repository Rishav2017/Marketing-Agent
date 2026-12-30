"use client";

import { Toast } from "@base-ui/react/toast";
import { CircleAlert, CircleCheck, Info, X } from "lucide-react";
import { useCallback, type ReactNode } from "react";
import { IconButton } from "./icon-button";

type ToastTone = "neutral" | "success" | "error";

interface ToastMessage {
  tone?: ToastTone;
  title: string;
  description?: string;
}

const icons: Record<ToastTone, ReactNode> = {
  neutral: <Info aria-hidden className="size-4.5 text-muted" />,
  success: <CircleCheck aria-hidden className="size-4.5 text-success-ink" />,
  error: <CircleAlert aria-hidden className="size-4.5 text-danger-ink" />,
};

/** Returns a function that shows a short message. Errors stay until dismissed. */
export function useToast() {
  const { add } = Toast.useToastManager<{ tone: ToastTone }>();
  return useCallback(
    ({ tone = "neutral", title, description }: ToastMessage) => {
      add({
        title,
        description,
        data: { tone },
        priority: tone === "error" ? "high" : "low",
        timeout: tone === "error" ? 0 : 6000,
      });
    },
    [add],
  );
}

function ToastList() {
  const { toasts } = Toast.useToastManager<{ tone: ToastTone }>();
  return toasts.map((toast) => (
    <Toast.Root
      key={toast.id}
      toast={toast}
      swipeDirection="right"
      className="focus-ring translate-x-(--toast-swipe-movement-x) rounded-card border border-line bg-raised text-ink shadow-raised transition-opacity data-ending-style:opacity-0 data-limited:hidden data-starting-style:opacity-0"
    >
      <Toast.Content className="flex items-start gap-3 p-4">
        <span className="mt-0.5 shrink-0">{icons[toast.data?.tone ?? "neutral"]}</span>
        <div className="flex min-w-0 flex-1 flex-col">
          <Toast.Title className="font-medium" />
          <Toast.Description className="text-muted" />
        </div>
        <Toast.Close
          render={<IconButton label="Dismiss" icon={<X aria-hidden />} className="-my-1 -mr-1" />}
        />
      </Toast.Content>
    </Toast.Root>
  ));
}

export function ToastProvider({ children }: { children: ReactNode }) {
  return (
    <Toast.Provider limit={3}>
      {children}
      <Toast.Portal>
        <Toast.Viewport className="fixed inset-x-4 bottom-4 z-30 ml-auto flex max-w-toast flex-col gap-2 outline-none">
          <ToastList />
        </Toast.Viewport>
      </Toast.Portal>
    </Toast.Provider>
  );
}
