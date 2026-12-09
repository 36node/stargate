"use client";

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";

import { checkPermission } from "./permission.js";
import type { StargateSession } from "./types.js";

export { checkPermission } from "./permission.js";
export type { StargateSession } from "./types.js";

export type PermissionHandlers = {
  /** Adds a list on top of the current permissions. Lists stack. */
  addPermissions: (permissions: string[]) => void;
  /** Removes one list previously added with addPermissions. */
  removePermissions: (permissions: string[]) => void;
  /** Replaces the list given to StargateProvider. Added lists are kept. */
  setPermissions: (permissions: string[]) => void;
};

const SessionContext = createContext<StargateSession | null | undefined>(
  undefined
);
const PermissionsContext = createContext<string[] | undefined>(undefined);
const PermissionHandlersContext = createContext<PermissionHandlers | undefined>(
  undefined
);

const NO_PERMISSIONS: string[] = [];

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/** Drops one occurrence: the same array if present, else one with equal content. */
function withoutOne(lists: string[][], target: string[]): string[][] {
  let index = lists.lastIndexOf(target);
  if (index < 0) {
    index = lists.findLastIndex((list) => sameList(list, target));
  }
  return index < 0 ? lists : lists.filter((_, at) => at !== index);
}

/** A copy that keeps its identity until the content changes. */
function useStableList(list: string[]): [list: string[], key: string] {
  const key = JSON.stringify(list);
  const stable = useMemo(() => JSON.parse(key) as string[], [key]);
  return [stable, key];
}

export function StargateProvider({
  session,
  permissions = NO_PERMISSIONS,
  children,
}: {
  session: StargateSession | null;
  /**
   * Permissions the application loaded for the current user. They are not
   * part of the Stargate session. A changed list replaces an earlier
   * setPermissions call.
   */
  permissions?: string[];
  children: ReactNode;
}) {
  const [provided, providedKey] = useStableList(permissions);
  const [replaced, setReplaced] = useState<{
    over: string;
    list: string[];
  } | null>(null);
  const [added, setAdded] = useState<string[][]>([]);

  const base = replaced?.over === providedKey ? replaced.list : provided;
  const current = useMemo(
    () => [...new Set([...base, ...added.flat()])],
    [base, added]
  );

  const setPermissions = useCallback(
    (list: string[]) => setReplaced({ over: providedKey, list }),
    [providedKey]
  );
  const addPermissions = useCallback(
    (list: string[]) => setAdded((lists) => [...lists, list]),
    []
  );
  const removePermissions = useCallback(
    (list: string[]) => setAdded((lists) => withoutOne(lists, list)),
    []
  );
  const handlers = useMemo(
    () => ({ addPermissions, removePermissions, setPermissions }),
    [addPermissions, removePermissions, setPermissions]
  );

  return (
    <SessionContext.Provider value={session}>
      <PermissionHandlersContext.Provider value={handlers}>
        <PermissionsContext.Provider value={current}>
          {children}
        </PermissionsContext.Provider>
      </PermissionHandlersContext.Provider>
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

/**
 * The Stargate account id of the session, or undefined when signed out.
 * Map it yourself if the application has its own user id.
 */
export function useLoginAccountId(): string | undefined {
  return useSession()?.accountId;
}

function usePermissionHandlers(): PermissionHandlers {
  const handlers = useContext(PermissionHandlersContext);
  if (handlers === undefined) {
    throw new Error("usePermissions requires a StargateProvider");
  }
  return handlers;
}

/** Client-side display only. Enforce authorization in server code with checkPermission. */
export function usePermissions(): readonly [string[], PermissionHandlers] {
  const handlers = usePermissionHandlers();
  const permissions = useContext(PermissionsContext) ?? NO_PERMISSIONS;
  return useMemo(
    () => [permissions, handlers] as const,
    [permissions, handlers]
  );
}

/**
 * Renders children when the current permissions satisfy `required`. A list
 * requires all of its entries. Pass a function to render both outcomes.
 */
export function PermissionGuard({
  required,
  children,
}: {
  required: string | string[];
  children: ReactNode | ((pass: boolean) => ReactNode);
}) {
  const [permissions] = usePermissions();
  const pass = checkPermission(permissions, ...[required].flat());
  if (typeof children === "function") {
    return <>{children(pass)}</>;
  }
  return pass ? children : null;
}

/**
 * Adds permissions while mounted and removes them on unmount. Several
 * injectors stack, and each removes only what it added. The permissions
 * apply after mount, so they are absent from server-rendered HTML.
 */
export function PermissionInjector({
  permissions,
  children,
}: {
  permissions: string[];
  children?: ReactNode;
}) {
  const { addPermissions, removePermissions } = usePermissionHandlers();
  const [list] = useStableList(permissions);
  useEffect(() => {
    if (list.length === 0) {
      return;
    }
    addPermissions(list);
    return () => removePermissions(list);
  }, [list, addPermissions, removePermissions]);

  return <>{children}</>;
}
