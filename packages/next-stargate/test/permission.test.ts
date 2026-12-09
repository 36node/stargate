import { describe, expect, it } from "vitest";

import { checkPermission } from "../src/permission.js";

describe("checkPermission", () => {
  const userPermissions = [
    "a:b:*",
    "a:*:c",
    "x:y:z",
    "j:!k",
    "m:n:!(c|d)",
    "u:(a|b):w",
    "q:*:!d",
  ];

  it("should return true when no required permissions are provided", () => {
    expect(checkPermission(userPermissions)).toBe(true);
  });

  it("should match permissions with wildcards (*)", () => {
    expect(checkPermission(userPermissions, "a:b:c")).toBe(true); // Matches 'a:b:*'
    expect(checkPermission(userPermissions, "a:b:d")).toBe(true); // Matches 'a:b:*'
    expect(checkPermission(userPermissions, "a:x:c")).toBe(true); // Matches 'a:*:c'
    expect(checkPermission(userPermissions, "x:y:z")).toBe(true); // Matches 'x:y:z'
  });

  it("should return false for permissions not in userPermissions", () => {
    expect(checkPermission(userPermissions, "a:e:b")).toBe(false); // No match
    expect(checkPermission(userPermissions, "x:y:*")).toBe(false); // No match
  });

  it("should handle exclusion permissions (!)", () => {
    expect(checkPermission(userPermissions, "j:k")).toBe(false); // Excluded by j:!k
    expect(checkPermission(userPermissions, "j:t")).toBe(true); // Matches j:!k
    expect(checkPermission(userPermissions, "m:n:d")).toBe(false); // Excluded by 'm:n:!(c|d)'
    expect(checkPermission(userPermissions, "m:n:e")).toBe(true); // Matches 'm:n:!(c|d)'
  });

  it("should handle grouped permissions (a|b)", () => {
    expect(checkPermission(userPermissions, "u:b:w")).toBe(true); // Matches 'u:(a|b):w'
    expect(checkPermission(userPermissions, "u:a:w")).toBe(true); // Matches 'u:(a|b):w'
    expect(checkPermission(userPermissions, "u:x:w")).toBe(false); // No match
  });

  it("should handle both wildcards and exclusion", () => {
    expect(checkPermission(userPermissions, "q:y:d")).toBe(false);
    expect(checkPermission(userPermissions, "q:y:c:d")).toBe(false);
    expect(checkPermission(userPermissions, "q:y:c")).toBe(true); // Matches 'q:*:!d'
  });

  it("should return true when all required permissions are satisfied (AND relationship)", () => {
    expect(checkPermission(userPermissions, "a:b:c", "x:y:z")).toBe(true); // Both satisfied
  });

  it("should return false when any required permission is not satisfied", () => {
    expect(checkPermission(userPermissions, "a:b:c", "x:z:j")).toBe(false); // 'x:z:j' not satisfied
  });
});

describe("checkPermission edge cases", () => {
  it("grants nothing from an empty list", () => {
    expect(checkPermission([], "a:b")).toBe(false);
    expect(checkPermission([])).toBe(true);
  });

  it("lets a whole-segment wildcard cover deeper segments", () => {
    expect(checkPermission(["a:*"], "a:b:c")).toBe(true);
    expect(checkPermission(["a:*"], "b:c")).toBe(false);
  });

  it("keeps a partial wildcard inside its segment", () => {
    expect(checkPermission(["a:b*:c"], "a:bxy:c")).toBe(true);
    expect(checkPermission(["a:b*:c"], "a:b:x:c")).toBe(false);
  });

  it("does not match a prefix or a longer string", () => {
    expect(checkPermission(["a:b"], "a:b:c")).toBe(false);
    expect(checkPermission(["a:b:c"], "a:b")).toBe(false);
  });
});

describe("checkPermission evaluation order", () => {
  it("stops at the first granted permission that matches", () => {
    expect(checkPermission(["a:b", "a:("], "a:b")).toBe(true);
  });

  it("lets a whole-segment wildcard in the middle span segments", () => {
    expect(checkPermission(["a:*:c"], "a:x:y:c")).toBe(true);
  });
});
