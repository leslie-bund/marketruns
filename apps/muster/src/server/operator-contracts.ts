import type { OperatorPermission } from "../lib/permissions";

export interface OperatorScope {
  organizationId: string;
  pointId: string;
}

export interface OperatorPathParameters {
  deliveryGroupId?: string;
  loadId?: string;
  cartId?: string;
  captureId?: string;
  planId?: string;
}

export interface OperatorContract {
  method: "GET" | "POST";
  permission: OperatorPermission | null;
  path(scope: OperatorScope, parameters?: OperatorPathParameters): string;
}

const pointPath = (scope: OperatorScope, suffix: string) =>
  `/operator/logistics/points/${encodeURIComponent(scope.pointId)}${suffix}?organizationId=${encodeURIComponent(scope.organizationId)}`;

const executionPlanPath = (scope: OperatorScope, parameters: OperatorPathParameters | undefined, action: string) => {
  if (!parameters?.planId) throw new Error("planId is required for Execution Plan operations");
  return pointPath(scope, `/execution-plans/${encodeURIComponent(parameters.planId)}/${action}`);
};

export const operatorContracts = {
  dashboard: { method: "GET", permission: null, path: (scope) => pointPath(scope, "/dashboard") },
  "incoming-carts": { method: "GET", permission: null, path: (scope) => pointPath(scope, "/carts/incoming") },
  inventory: { method: "GET", permission: null, path: (scope) => pointPath(scope, "/inventory") },
  "inventory-movements": { method: "POST", permission: "inventory:manage", path: (scope) => pointPath(scope, "/inventory/movements") },
  "linked-capture-create": { method: "POST", permission: "inventory:manage", path: (scope) => pointPath(scope, "/capture-links") },
  "linked-capture-status": {
    method: "GET",
    permission: null,
    path: (scope, parameters) => {
      if (!parameters?.captureId) throw new Error("captureId is required for linked capture status");
      return pointPath(scope, `/capture-links/${encodeURIComponent(parameters.captureId)}`);
    },
  },
  "second-mile-carts": { method: "GET", permission: null, path: (scope) => pointPath(scope, "/second-mile-carts") },
  "sortation-cart-measurement": {
    method: "POST",
    permission: "inventory:manage",
    path: (scope, parameters) => {
      if (!parameters?.cartId) throw new Error("cartId is required for Sortation Cart measurement");
      return pointPath(scope, `/carts/${encodeURIComponent(parameters.cartId)}/measurement`);
    },
  },
  "second-mile-load-seal": {
    method: "POST",
    permission: "inventory:manage",
    path: (scope, parameters) => {
      if (!parameters?.loadId) throw new Error("loadId is required for Second-Mile load sealing");
      return pointPath(scope, `/loads/${encodeURIComponent(parameters.loadId)}/seal`);
    },
  },
  routes: { method: "GET", permission: null, path: (scope) => pointPath(scope, "/routes") },
  runs: { method: "GET", permission: null, path: (scope) => pointPath(scope, "/runs") },
  "runner-associations": { method: "GET", permission: null, path: (scope) => pointPath(scope, "/runner-associations") },
  "dispatch-offers": { method: "POST", permission: "dispatch:manage", path: (scope) => pointPath(scope, "/dispatch/offers") },
  "execution-plans": { method: "GET", permission: null, path: (scope) => pointPath(scope, "/execution-plans") },
  "execution-plan-create": { method: "POST", permission: "dispatch:manage", path: (scope) => pointPath(scope, "/execution-plans") },
  "execution-plan-approve": {
    method: "POST",
    permission: "dispatch:manage",
    path: (scope, parameters) => executionPlanPath(scope, parameters, "approve"),
  },
  "execution-plan-publish": {
    method: "POST",
    permission: "dispatch:manage",
    path: (scope, parameters) => executionPlanPath(scope, parameters, "publish"),
  },
  "execution-plan-cancel": {
    method: "POST",
    permission: "dispatch:manage",
    path: (scope, parameters) => executionPlanPath(scope, parameters, "cancel"),
  },
  "execution-automation": { method: "POST", permission: "dispatch:manage", path: (scope) => pointPath(scope, "/automation") },
  "home-consolidation-replan": {
    method: "POST",
    permission: "dispatch:manage",
    path: (scope, parameters) => {
      if (!parameters?.deliveryGroupId) throw new Error("deliveryGroupId is required for home Consolidation replanning");
      return pointPath(scope, `/delivery-groups/${encodeURIComponent(parameters.deliveryGroupId)}/consolidation`);
    },
  },
  discrepancies: { method: "GET", permission: null, path: (scope) => pointPath(scope, "/discrepancies") },
  "discrepancy-record": { method: "POST", permission: "inventory:manage", path: (scope) => pointPath(scope, "/discrepancies") },
  "delivery-group-lock": {
    method: "POST",
    permission: "point:manage",
    path: (scope, parameters) => {
      if (!parameters?.deliveryGroupId) throw new Error("deliveryGroupId is required for readiness locking");
      return pointPath(scope, `/delivery-groups/${encodeURIComponent(parameters.deliveryGroupId)}/lock`);
    },
  },
  permissions: { method: "GET", permission: null, path: (scope) => pointPath(scope, "/permissions") },
  "verification-documents": { method: "GET", permission: null, path: (scope) => pointPath(scope, "/verification/documents") },
  "verification-document-create": { method: "POST", permission: "point:manage", path: (scope) => pointPath(scope, "/verification/documents") },
  "verification-premises": { method: "GET", permission: null, path: (scope) => pointPath(scope, "/verification/premises") },
  "verification-premises-create": { method: "POST", permission: "point:manage", path: (scope) => pointPath(scope, "/verification/premises") },
  "custody-challenge": { method: "POST", permission: "custody:confirm", path: (scope) => pointPath(scope, "/custody/challenges") },
  "custody-verify": { method: "POST", permission: "custody:confirm", path: (scope) => pointPath(scope, "/custody/verify") },
  "custody-confirm": { method: "POST", permission: "custody:confirm", path: (scope) => pointPath(scope, "/custody/confirm") },
  "custody-pending": { method: "POST", permission: "custody:confirm", path: (scope) => pointPath(scope, "/custody/pending") },
} satisfies Record<string, OperatorContract>;

export type OperatorOperation = keyof typeof operatorContracts;

export function isOperatorOperation(value: string): value is OperatorOperation {
  return Object.hasOwn(operatorContracts, value);
}
