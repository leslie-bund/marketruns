import { z } from "zod";
import { proxyOperatorContract } from "../../../../src/server/edge";
import { getOperatorSession, identityErrorResponse } from "../../../../src/server/session";
import { isOperatorOperation, operatorContracts, type OperatorOperation, type OperatorPathParameters } from "../../../../src/server/operator-contracts";
import {
  CustodyChallengeInputSchema,
  CustodyConfirmInputSchema,
  CustodyVerifyInputSchema,
  DeliveryGroupLockInputSchema,
  DispatchOfferInputSchema,
  InventoryMovementInputSchema,
  LinkedCaptureInputSchema,
  PackagingDiscrepancyInputSchema,
  SecondMileSealInputSchema,
  SortationCartMeasurementInputSchema,
  ExecutionPlanCreateInputSchema,
  ExecutionPlanVersionInputSchema,
  ExecutionAutomationInputSchema,
  HomeConsolidationReplanInputSchema,
} from "../../../../src/lib/logistics";
import {
  PremisesEvidenceCreateInputSchema,
  VerificationDocumentCreateInputSchema,
} from "../../../../src/lib/verification";

const ScopeSchema = z.object({
  organizationId: z.string().min(1).max(200),
  pointId: z.string().min(1).max(200),
}).strip();

const MutationSchemas: Partial<Record<OperatorOperation, z.ZodTypeAny>> = {
  "inventory-movements": InventoryMovementInputSchema,
  "linked-capture-create": LinkedCaptureInputSchema,
  "second-mile-load-seal": SecondMileSealInputSchema,
  "sortation-cart-measurement": SortationCartMeasurementInputSchema,
  "dispatch-offers": DispatchOfferInputSchema,
  "execution-plan-create": ExecutionPlanCreateInputSchema,
  "execution-plan-approve": ExecutionPlanVersionInputSchema,
  "execution-plan-publish": ExecutionPlanVersionInputSchema,
  "execution-plan-cancel": ExecutionPlanVersionInputSchema,
  "execution-automation": ExecutionAutomationInputSchema,
  "home-consolidation-replan": HomeConsolidationReplanInputSchema,
  "discrepancy-record": PackagingDiscrepancyInputSchema,
  "delivery-group-lock": DeliveryGroupLockInputSchema,
  "verification-document-create": VerificationDocumentCreateInputSchema,
  "verification-premises-create": PremisesEvidenceCreateInputSchema,
  "custody-challenge": CustodyChallengeInputSchema,
  "custody-verify": CustodyVerifyInputSchema,
  "custody-confirm": CustodyConfirmInputSchema,
  "custody-pending": CustodyConfirmInputSchema,
};
const ExecutionPlanVersionOperations = new Set<OperatorOperation>([
  "execution-plan-approve",
  "execution-plan-publish",
  "execution-plan-cancel",
]);
const BodyIdempotencyOperations = new Set<OperatorOperation>([
  "inventory-movements",
  "dispatch-offers",
  "execution-plan-create",
  "execution-plan-approve",
  "execution-plan-publish",
  "execution-plan-cancel",
  "execution-automation",
  "custody-confirm",
  "custody-pending",
]);

function invalid(message: string): Response {
  return Response.json({ error: "invalid-request", message }, { status: 400 });
}

function mutationPayload(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const payload = { ...raw as Record<string, unknown> };
  delete payload.organizationId;
  delete payload.pointId;
  return payload;
}

async function handle(request: Request, context: { params: Promise<{ operation: string[] }> }): Promise<Response> {
  const { operation: segments } = await context.params;
  if (segments.length !== 1 || !isOperatorOperation(segments[0]!)) {
    return Response.json({ error: "not-found", message: "Unknown operator operation." }, { status: 404 });
  }
  const operation = segments[0];
  const contract = operatorContracts[operation];
  if (request.method !== contract.method) return Response.json({ error: "method-not-allowed" }, { status: 405 });
  const jsonBody = request.method === "POST" ? await request.json().catch(() => null) : null;
  const scopeInput = request.method === "GET" ? Object.fromEntries(new URL(request.url).searchParams) : jsonBody;
  const scopeResult = ScopeSchema.safeParse(scopeInput);
  if (!scopeResult.success) return invalid("organizationId and pointId are required.");
  const scope = scopeResult.data;
  try {
    const session = await getOperatorSession(request.headers, scope.organizationId);
    if (!session) return Response.json({ error: "unauthenticated", message: "Sign in to continue." }, { status: 401 });
    if (!session.membership) return Response.json({ error: "forbidden", message: "Operator membership is required." }, { status: 403 });
    let body: BodyInit | undefined;
    let contentType: string | undefined;
    let pathParameters: OperatorPathParameters | undefined;
    const headers = new Headers(request.headers);
    if (contract.method === "POST") {
      const idempotencyKey = request.headers.get("idempotency-key") ?? crypto.randomUUID();
      headers.set("idempotency-key", idempotencyKey);
      const schema = MutationSchemas[operation];
      const parsed = schema?.safeParse(mutationPayload(jsonBody));
      if (!parsed || !parsed.success) return invalid("The operator mutation failed validation.");
      const data = parsed.data as Record<string, unknown>;
      if (operation === "delivery-group-lock" || operation === "home-consolidation-replan") {
        pathParameters = { deliveryGroupId: data.deliveryGroupId as string };
        if (operation === "home-consolidation-replan") {
          body = JSON.stringify({ nextPointId: data.nextPointId });
          contentType = "application/json";
        }
      } else if (operation === "second-mile-load-seal") {
        const { loadId, ...seal } = data;
        pathParameters = { loadId: loadId as string };
        body = JSON.stringify(seal);
        contentType = "application/json";
      } else if (operation === "sortation-cart-measurement") {
        const { cartId, ...measurement } = data;
        pathParameters = { cartId: cartId as string };
        body = JSON.stringify(measurement);
        contentType = "application/json";
      } else if (ExecutionPlanVersionOperations.has(operation)) {
        pathParameters = { planId: data.planId as string };
        body = JSON.stringify({ version: data.version });
        contentType = "application/json";
      } else {
        body = JSON.stringify(BodyIdempotencyOperations.has(operation) ? { ...data, idempotencyKey } : data);
        contentType = "application/json";
      }
    }
    if (operation === "linked-capture-status") {
      const captureId = new URL(request.url).searchParams.get("captureId");
      if (!captureId) return invalid("captureId is required.");
      pathParameters = { captureId };
    }
    return await proxyOperatorContract({
      contract,
      scope,
      headers,
      body,
      contentType,
      pathParameters,
      userId: session.user.id,
      role: session.membership.role,
    });
  } catch (cause) {
    return identityErrorResponse(cause);
  }
}

export const runtime = "nodejs";
export { handle as GET, handle as POST };
