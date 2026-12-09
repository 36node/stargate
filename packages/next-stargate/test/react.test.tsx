// @vitest-environment jsdom
import { act, type ReactNode, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  PermissionGuard,
  type PermissionHandlers,
  PermissionInjector,
  StargateProvider,
  useLoginAccountId,
  usePermissions,
  useSession,
} from "../src/react.js";

(
  globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const session = {
  accountId: "acc_1",
  sessionId: "ses_1",
  ns: null,
  expiresAt: "2030-01-01T00:00:00.000Z",
};

let container: HTMLDivElement;
let root: Root;
let handlers: PermissionHandlers;
let renders = 0;

function Probe() {
  const [permissions, current] = usePermissions();
  handlers = current;
  renders += 1;
  return <output>{permissions.join(",")}</output>;
}

function render(node: ReactNode) {
  act(() => root.render(node));
}

function shown() {
  return container.querySelector("output")?.textContent;
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  renders = 0;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("StargateProvider permissions", () => {
  it("defaults to no permissions and keeps the session", () => {
    function Account() {
      return <b>{useSession()?.accountId}</b>;
    }
    render(
      <StargateProvider session={session}>
        <Probe />
        <Account />
      </StargateProvider>
    );
    expect(shown()).toBe("");
    expect(container.querySelector("b")?.textContent).toBe("acc_1");
  });

  it("exposes the account id of the session", () => {
    function Id() {
      return <b>{String(useLoginAccountId())}</b>;
    }
    render(
      <StargateProvider session={session}>
        <Id />
      </StargateProvider>
    );
    expect(container.querySelector("b")?.textContent).toBe("acc_1");
    render(
      <StargateProvider session={null}>
        <Id />
      </StargateProvider>
    );
    expect(container.querySelector("b")?.textContent).toBe("undefined");
    expect(() => renderToString(<Id />)).toThrow(
      "useSession requires a StargateProvider"
    );
  });

  it("requires a provider", () => {
    expect(() => renderToString(<Probe />)).toThrow(
      "usePermissions requires a StargateProvider"
    );
    expect(() =>
      renderToString(<PermissionGuard required="a">x</PermissionGuard>)
    ).toThrow("usePermissions requires a StargateProvider");
  });

  it("follows the permissions prop when its content changes", () => {
    const tree = (permissions: string[]) => (
      <StargateProvider permissions={permissions} session={session}>
        <Probe />
      </StargateProvider>
    );
    render(tree(["a:read"]));
    expect(shown()).toBe("a:read");
    const before = renders;
    render(tree(["a:read"]));
    expect(shown()).toBe("a:read");
    render(tree(["b:read"]));
    expect(shown()).toBe("b:read");
    expect(renders).toBeGreaterThan(before);
  });

  it("replaces the provided list with setPermissions until the prop changes", () => {
    const tree = (permissions: string[]) => (
      <StargateProvider permissions={permissions} session={session}>
        <Probe />
      </StargateProvider>
    );
    render(tree(["a"]));
    act(() => handlers.addPermissions(["x"]));
    act(() => handlers.setPermissions(["b"]));
    expect(shown()).toBe("b,x");
    render(tree(["a"]));
    expect(shown()).toBe("b,x");
    render(tree(["c"]));
    expect(shown()).toBe("c,x");
  });

  it("stacks added lists and removes one at a time", () => {
    render(
      <StargateProvider permissions={["a"]} session={session}>
        <Probe />
      </StargateProvider>
    );
    const first = handlers;
    const shared = ["x"];
    act(() => {
      handlers.addPermissions(shared);
      handlers.addPermissions(shared);
      handlers.addPermissions(["a", "y"]);
    });
    expect(shown()).toBe("a,x,y");
    expect(handlers.addPermissions).toBe(first.addPermissions);
    expect(handlers.removePermissions).toBe(first.removePermissions);
    act(() => handlers.removePermissions(shared));
    expect(shown()).toBe("a,x,y");
    act(() => handlers.removePermissions(shared));
    expect(shown()).toBe("a,y");
    act(() => handlers.removePermissions(["a", "y"]));
    expect(shown()).toBe("a");
    act(() => handlers.removePermissions(["never-added"]));
    expect(shown()).toBe("a");
  });
});

describe("PermissionGuard", () => {
  const guarded = (permissions: string[], node: ReactNode) => (
    <StargateProvider permissions={permissions} session={session}>
      {node}
    </StargateProvider>
  );

  it("renders children only when the permission is granted", () => {
    render(
      guarded(
        ["order:*"],
        <>
          <PermissionGuard required="order:read">
            <i>yes</i>
          </PermissionGuard>
          <PermissionGuard required="user:read">
            <u>no</u>
          </PermissionGuard>
        </>
      )
    );
    expect(container.querySelector("i")?.textContent).toBe("yes");
    expect(container.querySelector("u")).toBeNull();
  });

  it("passes the outcome to a function child", () => {
    render(
      guarded(
        ["order:read"],
        <>
          <PermissionGuard required="order:read">
            {(pass) => <i>{String(pass)}</i>}
          </PermissionGuard>
          <PermissionGuard required="order:write">
            {(pass) => <u>{String(pass)}</u>}
          </PermissionGuard>
        </>
      )
    );
    expect(container.querySelector("i")?.textContent).toBe("true");
    expect(container.querySelector("u")?.textContent).toBe("false");
  });

  it("requires every entry of a list", () => {
    render(
      guarded(
        ["order:read"],
        <>
          <PermissionGuard required={["order:read"]}>
            <i>one</i>
          </PermissionGuard>
          <PermissionGuard required={["order:read", "order:write"]}>
            <u>both</u>
          </PermissionGuard>
        </>
      )
    );
    expect(container.querySelector("i")?.textContent).toBe("one");
    expect(container.querySelector("u")).toBeNull();
  });

  it("is decided from the provided list during server rendering", () => {
    const html = renderToString(
      guarded(
        ["order:read"],
        <>
          <PermissionGuard required="order:read">
            <i>yes</i>
          </PermissionGuard>
          <PermissionGuard required="order:write">
            <u>no</u>
          </PermissionGuard>
          <PermissionInjector permissions={["order:write"]} />
        </>
      )
    );
    expect(html).toContain("<i>yes</i>");
    expect(html).not.toContain("<u>");
  });
});

describe("PermissionInjector", () => {
  const SHARED = ["extra:read"];

  function tree(options: { first: boolean; second: boolean; list?: string[] }) {
    return (
      <StargateProvider permissions={["base"]} session={session}>
        <Probe />
        {options.first ? (
          <PermissionInjector permissions={options.list ?? SHARED}>
            <i>child</i>
          </PermissionInjector>
        ) : null}
        {options.second ? <PermissionInjector permissions={SHARED} /> : null}
      </StargateProvider>
    );
  }

  it("adds on mount, renders children and removes on unmount", () => {
    render(tree({ first: true, second: false }));
    expect(shown()).toBe("base,extra:read");
    expect(container.querySelector("i")?.textContent).toBe("child");
    render(tree({ first: false, second: false }));
    expect(shown()).toBe("base");
  });

  it("keeps a permission while another injector with the same array is mounted", () => {
    render(tree({ first: true, second: true }));
    expect(shown()).toBe("base,extra:read");
    render(tree({ first: false, second: true }));
    expect(shown()).toBe("base,extra:read");
    render(tree({ first: false, second: false }));
    expect(shown()).toBe("base");
  });

  it("swaps its permissions when the list changes", () => {
    render(tree({ first: true, second: false, list: ["one"] }));
    expect(shown()).toBe("base,one");
    render(tree({ first: true, second: false, list: ["two"] }));
    expect(shown()).toBe("base,two");
  });

  it("settles with an inline array that is recreated on every render", () => {
    render(tree({ first: true, second: false, list: ["inline"] }));
    const settled = renders;
    render(tree({ first: true, second: false, list: ["inline"] }));
    expect(shown()).toBe("base,inline");
    expect(renders - settled).toBeLessThanOrEqual(1);
  });

  it("ignores an empty list", () => {
    render(tree({ first: true, second: false, list: [] }));
    expect(shown()).toBe("base");
  });

  it("survives StrictMode double mounting", () => {
    render(<StrictMode>{tree({ first: true, second: false })}</StrictMode>);
    expect(shown()).toBe("base,extra:read");
    render(<StrictMode>{tree({ first: false, second: false })}</StrictMode>);
    expect(shown()).toBe("base");
  });
});
