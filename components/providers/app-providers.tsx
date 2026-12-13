"use client";

import type { ReactNode } from "react";

import { ReaderTabsProvider } from "@/components/reader/reader-tabs-provider";
import { TooltipProvider } from "@/components/ui/tooltip";

/**
 * Client-side providers mounted at the root of the app (zero-auth mode).
 */
export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <ReaderTabsProvider>
      <TooltipProvider delayDuration={250} skipDelayDuration={150}>
        {children}
      </TooltipProvider>
    </ReaderTabsProvider>
  );
}
