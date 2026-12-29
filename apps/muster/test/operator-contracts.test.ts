import { describe, expect, it } from "vitest";
import { isOperatorOperation, operatorContracts, type OperatorOperation, type OperatorScope } from "../src/server/operator-contracts";

const scope: OperatorScope = { organizationId: "org 1", pointId: "point/1" };

 describe("edge operator contracts", () => {
  it("uses only canonical /operator/logistics endpoints", () => {
    for (const [operation, contract] of Object.entries(operatorContracts)) {
      expect(isOperatorOperation(operation)).toBe(true);
      expect(contract.path(scope, { deliveryGroupId: "group/1", loadId: "load/1", cartId: "cart/1", captureId: "capture/1", planId: "plan/1" })).toMatch(/^\/operator\/logistics\//);
    }
    expect(operatorContracts.dashboard.path(scope)).toBe("/operator/logistics/points/point%2F1/dashboard?organizationId=org%201");
    expect(operatorContracts["incoming-carts"].path(scope)).toBe("/operator/logistics/points/point%2F1/carts/incoming?organizationId=org%201");
    expect(operatorContracts.routes.path(scope)).toBe("/operator/logistics/points/point%2F1/routes?organizationId=org%201");
    expect(operatorContracts.runs.path(scope)).toBe("/operator/logistics/points/point%2F1/runs?organizationId=org%201");
    expect(isOperatorOperation("settlement")).toBe(false);
    expect(isOperatorOperation("custody-receipt")).toBe(false);
    expect(isOperatorOperation("verification-document-review")).toBe(false);
  });

  it("uses Trip dispatch offers and canonical custody operations", () => {
    expect(operatorContracts["dispatch-offers"].path(scope)).toBe("/operator/logistics/points/point%2F1/dispatch/offers?organizationId=org%201");
    expect(operatorContracts["dispatch-offers"].method).toBe("POST");
    expect(operatorContracts["dispatch-offers"].permission).toBe("dispatch:manage");
    for (const [operation, suffix] of [
      ["custody-challenge", "challenges"],
      ["custody-verify", "verify"],
      ["custody-confirm", "confirm"],
      ["custody-pending", "pending"],
    ] as const) {
      expect(operatorContracts[operation].path(scope)).toBe(`/operator/logistics/points/point%2F1/custody/${suffix}?organizationId=org%201`);
      expect(operatorContracts[operation].permission).toBe("custody:confirm");
    }
  });

  it("covers discrepancies, readiness locking, inventory, associations, and permissions", () => {
    expect(operatorContracts.discrepancies.path(scope)).toBe("/operator/logistics/points/point%2F1/discrepancies?organizationId=org%201");
    expect(operatorContracts["discrepancy-record"].path(scope)).toBe(operatorContracts.discrepancies.path(scope));
    expect(operatorContracts["discrepancy-record"].permission).toBe("inventory:manage");
    expect(operatorContracts["delivery-group-lock"].path(scope, { deliveryGroupId: "group/1", loadId: "load/1", cartId: "cart/1", captureId: "capture/1", planId: "plan/1" })).toBe("/operator/logistics/points/point%2F1/delivery-groups/group%2F1/lock?organizationId=org%201");
    expect(() => operatorContracts["delivery-group-lock"].path(scope, undefined)).toThrow("deliveryGroupId");
    expect(operatorContracts["delivery-group-lock"].permission).toBe("point:manage");
    expect(operatorContracts["runner-associations"].path(scope)).toBe("/operator/logistics/points/point%2F1/runner-associations?organizationId=org%201");
    expect(operatorContracts.permissions.path(scope)).toBe("/operator/logistics/points/point%2F1/permissions?organizationId=org%201");
    expect(operatorContracts["inventory-movements"].permission).toBe("inventory:manage");
    expect(operatorContracts["linked-capture-create"].path(scope)).toBe("/operator/logistics/points/point%2F1/capture-links?organizationId=org%201");
    expect(operatorContracts["linked-capture-status"].path(scope, { captureId: "capture/1", planId: "plan/1" })).toBe("/operator/logistics/points/point%2F1/capture-links/capture%2F1?organizationId=org%201");
    expect(() => operatorContracts["linked-capture-status"].path(scope, undefined)).toThrow("captureId");
    expect(operatorContracts["second-mile-carts"].path(scope)).toBe("/operator/logistics/points/point%2F1/second-mile-carts?organizationId=org%201");
    expect(operatorContracts["sortation-cart-measurement"].path(scope, { cartId: "cart/1" })).toBe("/operator/logistics/points/point%2F1/carts/cart%2F1/measurement?organizationId=org%201");
    expect(operatorContracts["sortation-cart-measurement"].permission).toBe("inventory:manage");
    expect(() => operatorContracts["sortation-cart-measurement"].path(scope, undefined)).toThrow("cartId");
    expect(operatorContracts["second-mile-load-seal"].path(scope, { loadId: "load/1" })).toBe("/operator/logistics/points/point%2F1/loads/load%2F1/seal?organizationId=org%201");
    expect(operatorContracts["second-mile-load-seal"].permission).toBe("inventory:manage");
    expect(() => operatorContracts["second-mile-load-seal"].path(scope, undefined)).toThrow("loadId");
  });

  it("exposes verification submission and listing without operator self-review", () => {
    expect(operatorContracts["verification-documents"].path(scope)).toBe("/operator/logistics/points/point%2F1/verification/documents?organizationId=org%201");
    expect(operatorContracts["verification-document-create"].path(scope)).toBe(operatorContracts["verification-documents"].path(scope));
    expect(operatorContracts["verification-premises"].path(scope)).toBe("/operator/logistics/points/point%2F1/verification/premises?organizationId=org%201");
    expect(operatorContracts["verification-premises-create"].path(scope)).toBe(operatorContracts["verification-premises"].path(scope));
    expect(operatorContracts["verification-document-create"].permission).toBe("point:manage");
    expect(operatorContracts["verification-premises-create"].permission).toBe("point:manage");
    expect(Object.values(operatorContracts).every((contract) => !contract.path(scope, { deliveryGroupId: "group/1", loadId: "load/1", cartId: "cart/1", captureId: "capture/1", planId: "plan/1" }).includes("/review"))).toBe(true);
  });

  it("defines every operation consumed by the UI", () => {
    const expected: OperatorOperation[] = [
      "dashboard", "incoming-carts", "inventory", "inventory-movements", "linked-capture-create", "linked-capture-status", "second-mile-carts", "sortation-cart-measurement", "second-mile-load-seal", "routes", "runs", "runner-associations",
      "dispatch-offers", "execution-plans", "execution-plan-create", "execution-plan-approve", "execution-plan-publish", "execution-plan-cancel", "execution-automation", "home-consolidation-replan",
      "discrepancies", "discrepancy-record", "delivery-group-lock", "permissions",
      "custody-challenge", "custody-verify", "custody-confirm", "custody-pending",
      "verification-documents", "verification-document-create", "verification-premises", "verification-premises-create",
    ];
    expect(Object.keys(operatorContracts).sort()).toEqual(expected.sort());
  });
});
