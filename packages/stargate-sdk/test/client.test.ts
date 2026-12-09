import { expect, it } from "vitest";

import {
  createStargateClient,
  StargateApiError,
  StargateTransportError,
} from "../src/index.js";

it("freezes the namespace and captures credentials once", async () => {
  const calls: RequestInit[] = [];
  const options = {
    endpoint: "http://localhost:9528/",
    apiKey: "secret",
    ns: "customer",
    fetch: async (_url: unknown, init?: RequestInit) => {
      calls.push(init!);
      return Response.json({});
    },
  };
  const client = createStargateClient(options);
  options.ns = "admin";
  options.apiKey = "changed";
  await client.accounts.create({ phone: "123", password: "password" });
  await client.login({ login: "123", password: "password" });
  for (const call of calls) {
    expect(call.headers).toMatchObject({
      "x-api-key": "secret",
      "x-auth-ns": "customer",
    });
  }
  expect(Object.isFrozen(client)).toBe(true);
});
it.each([
  undefined,
  null,
])("omits ns header for default space %s", async (ns) => {
  const client = createStargateClient({
    endpoint: "https://auth.example",
    apiKey: "secret",
    ns,
    fetch: async (_url, init) => {
      expect(init?.headers).not.toHaveProperty("x-auth-ns");
      return Response.json({});
    },
  });
  expect(client.ns).toBe(null);
  await client.login({ login: "name", password: "secret" });
});
it("maps API errors with request id", async () => {
  const client = createStargateClient({
    endpoint: "https://auth.example",
    apiKey: "secret",
    fetch: async () =>
      Response.json(
        {
          error: { code: "LOGIN_INVALID", message: "invalid" },
          requestId: "request-1",
        },
        { status: 401 }
      ),
  });
  await expect(
    client.login({ login: "a", password: "b" })
  ).rejects.toMatchObject({
    name: "StargateApiError",
    code: "LOGIN_INVALID",
    status: 401,
    requestId: "request-1",
  });
});
it("does not retry mutations or follow redirects with credentials", async () => {
  let calls = 0;
  const client = createStargateClient({
    endpoint: "https://auth.example",
    apiKey: "secret",
    fetch: async (_url, init) => {
      calls += 1;
      expect(init?.redirect).toBe("error");
      throw new Error("network");
    },
  });
  await expect(
    client.accounts.create({ phone: "1", password: "password" })
  ).rejects.toBeInstanceOf(StargateTransportError);
  expect(calls).toBe(1);
});
it.each(["", "a/b", " "])("rejects bad ns %s", (ns) =>
  expect(() =>
    createStargateClient({
      endpoint: "https://auth.example",
      apiKey: "key",
      ns,
    })
  ).toThrow());
it("supports no-content responses and token forwarding", async () => {
  const client = createStargateClient({
    endpoint: "https://auth.example",
    apiKey: "key",
    fetch: async (_url, init) => {
      expect(init?.headers).toMatchObject({
        authorization: "Bearer token",
        "x-api-key": "key",
      });
      return new Response(null, { status: 204 });
    },
  });
  expect(await client.logout("token")).toBeUndefined();
});
it("errors are distinguishable", () =>
  expect(new StargateApiError("X", 400, "x")).toBeInstanceOf(Error));

it("enforces the configured timeout without retry", async () => {
  let calls = 0;
  const client = createStargateClient({
    endpoint: "https://auth.example",
    apiKey: "key",
    timeoutMs: 10,
    fetch: (_url, init) =>
      new Promise((_resolve, reject) => {
        calls += 1;
        init?.signal?.addEventListener(
          "abort",
          () => reject(init.signal?.reason),
          { once: true }
        );
      }),
  });
  await expect(
    client.login({ login: "a", password: "b" })
  ).rejects.toBeInstanceOf(StargateTransportError);
  expect(calls).toBe(1);
});

it("fetches the public signing keys", async () => {
  const calls: [string, RequestInit][] = [];
  const client = createStargateClient({
    endpoint: "https://auth.example",
    apiKey: "secret",
    ns: "customer",
    fetch: async (url: unknown, init?: RequestInit) => {
      calls.push([String(url), init!]);
      return Response.json({ keys: [] });
    },
  });
  expect(await client.jwks()).toEqual({ keys: [] });
  expect(calls[0]?.[0]).toBe("https://auth.example/v1/auth/jwks");
  expect(calls[0]?.[1]).toMatchObject({ method: "GET" });
});
