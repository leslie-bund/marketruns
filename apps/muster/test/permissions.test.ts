import { describe, expect, it } from "vitest";
import { isOperatorRole, permissionsForRole, roleCan } from "../src/lib/permissions";

 describe("operator point permissions", () => {
  it("separates receiver and dispatcher write authority", () => {
    expect(roleCan("receiver", "custody:confirm")).toBe(true);
    expect(roleCan("receiver", "inventory:manage")).toBe(true);
    expect(roleCan("receiver", "dispatch:manage")).toBe(false);
    expect(roleCan("dispatcher", "dispatch:manage")).toBe(true);
    expect(roleCan("dispatcher", "custody:confirm")).toBe(false);
  });

  it("keeps viewers read-only and limits membership administration", () => {
    expect(permissionsForRole("viewer")).toEqual([]);
    expect(roleCan("receiver", "member:manage")).toBe(false);
    expect(roleCan("manager", "member:manage")).toBe(true);
    expect(roleCan("owner", "point:manage")).toBe(true);
  });

  it("rejects unrecognized organization roles", () => {
    expect(isOperatorRole("admin")).toBe(false);
    expect(isOperatorRole("manager")).toBe(true);
  });
});
