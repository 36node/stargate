"use client";

import { createContext, type ReactNode, useContext } from "react";

import type { StargateSession } from "./types.js";

export type { StargateSession } from "./types.js";

const SessionContext = createContext<StargateSession | null | undefined>(
  undefined
);

export function StargateProvider({
  session,
  children,
}: {
  session: StargateSession | null;
  children: ReactNode;
}) {
  return (
    <SessionContext.Provider value={session}>
      {children}
    </SessionContext.Provider>
  );
}

/** Client-side display only. Enforce authentication in server code with getSession/requireSession. */
export function useSession(): StargateSession | null {
  const value = useContext(SessionContext);
  if (value === undefined) {
    throw new Error("useSession requires a StargateProvider");
  }
  return value;
}
