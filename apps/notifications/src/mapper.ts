import { ServerEventSchema, type NotificationCategory, type ServerEvent } from "@market-runs/proto";
import type { NotificationDraft } from "./drafts.js";
import { mapOperationalEvent } from "./operational.js";

function unique(values: Array<string | null | undefined>): string[] {
  return [...new Set(values.filter((value): value is string => typeof value === "string" && value.length > 0 && value !== "anonymous" && value !== "buyer:anonymous" && value !== "platform"))];
}

function draftsFor(
  sourceEventId: string,
  occurredAt: number,
  event: ServerEvent,
  recipients: Array<string | null | undefined>,
  content: { category?: NotificationCategory; title: string; body: string; deepLink?: string; data?: Record<string, unknown>; email?: "receipt" | "security" },
  linkFor?: (recipientId: string) => string,
): NotificationDraft[] {
  return unique(recipients).map((recipientId) => ({
    sourceEventId,
    sourceEventType: event.type,
    recipientId,
    dedupeKey: `${sourceEventId}:${recipientId}`,
    category: content.category ?? "marketplace",
    title: content.title,
    body: content.body,
    ...(content.deepLink || linkFor ? { deepLink: linkFor?.(recipientId) ?? content.deepLink ?? "/notifications" } : {}),
    data: content.data ?? {},
    occurredAt,
    ...(content.email ? { email: content.email } : {}),
  }));
}

/** Maps trusted event attribution; the queue consumer may add worker-resolved Ops recipients. Missing parallel-work contracts skip safely. */
export function mapServerEvent(sourceEventId: string, occurredAt: number, input: unknown): NotificationDraft[] {
  const parsed = ServerEventSchema.safeParse(input);
  if (!parsed.success) return mapOperationalEvent(sourceEventId, occurredAt, input);
  const event = parsed.data;
  switch (event.type) {
    case "participant.recorded":
      return draftsFor(sourceEventId, occurredAt, event, [event.participant.id], {
        category: "security",
        title: event.participant.kycStatus === "verified" ? "Identity verified" : "Identity verification update",
        body: event.participant.kycStatus === "verified" ? "Your identity verification passed." : `Your identity verification status is ${event.participant.kycStatus}.`,
        deepLink: "/notifications",
        data: { status: event.participant.kycStatus },
        email: "security",
      });
    case "intent.recorded":
      return draftsFor(sourceEventId, occurredAt, event, [event.intent.buyerId], {
        title: "Intent posted",
        body: `${event.intent.shopItem} is now visible to matching stores.`,
        deepLink: "/buyer",
        data: { intentId: event.intent.id },
      });
    case "intent.expired":
      return draftsFor(sourceEventId, occurredAt, event, [event.buyerId], {
        title: "Intent expired",
        body: "Your intent has expired and can no longer receive offers.",
        deepLink: "/buyer/post",
        data: { intentId: event.intentId },
      });
    case "product.offered":
      return draftsFor(sourceEventId, occurredAt, event, [event.buyerId], {
        title: "New offer received",
        body: `${event.product.sellerName} offered ${event.product.shopItem}.`,
        deepLink: `/buyer/products?intentId=${encodeURIComponent(event.product.intentId)}&productId=${encodeURIComponent(event.product.id)}`,
        data: { productId: event.product.id, intentId: event.product.intentId },
      });
    case "negotiation.price-adjusted": {
      const recipient = event.by === "seller" ? event.buyerId : event.sellerParticipantId;
      return draftsFor(sourceEventId, occurredAt, event, [recipient], {
        title: "Offer price updated",
        body: `The ${event.by} adjusted the offer price.`,
        data: { productId: event.productId },
      }, (recipientId) => recipientId === event.sellerParticipantId
        ? `/seller/negotiation?productId=${encodeURIComponent(event.productId)}`
        : `/buyer/negotiation?productId=${encodeURIComponent(event.productId)}`);
    }
    case "product.retired":
      return draftsFor(sourceEventId, occurredAt, event, [event.buyerId], {
        title: "Offer no longer available",
        body: `The offer was ${event.reason.replace("-", " ")}.`,
        deepLink: "/buyer",
        data: { productId: event.productId, intentId: event.intentId },
      });
    case "cart.updated":
      return draftsFor(sourceEventId, occurredAt, event, [event.cart.buyerId], {
        title: "Cart updated",
        body: `${event.cart.products.length} accepted ${event.cart.products.length === 1 ? "product" : "products"} in your cart.`,
        deepLink: "/buyer/cart",
        data: { cartId: event.cart.id },
      });
    case "cart.retired":
      return draftsFor(sourceEventId, occurredAt, event, [event.snapshot.buyerId], {
        title: event.reason === "deadline-expired" ? "Cart expired" : "Cart closed",
        body: event.reason === "deadline-expired" ? "Your cart deadline passed and its offers were retired." : "Your cart has closed.",
        deepLink: "/buyer/cart",
        data: { cartId: event.cartId },
      });
    case "store.recorded":
      return draftsFor(sourceEventId, occurredAt, event, [event.store.sellerParticipantId], {
        title: "Store registered",
        body: `${event.store.name} is registered in ${event.store.market}.`,
        deepLink: "/seller",
        data: { storeId: event.store.id },
      });
    default:
      // Queue-only payment execution and legacy events without recipient attribution
      // are handled by explicit trusted transitions, never inferred here.
      return [];
  }
}
