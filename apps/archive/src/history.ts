import { and, desc, eq } from "drizzle-orm";
import { CartSchema, ParticipantHistorySchema, ProductSchema, type ParticipantHistory } from "@market-runs/proto";
import { archivedProducts, cartsArchive } from "../../../infra/drizzle/schema.js";
import type { ArchiveTx } from "./persist.js";

export function parseParticipantHistoryQuery(url: URL): { participantId: string; role: "buyer" | "seller" | "runner" } | Response {
  const participantId = url.searchParams.get("participantId");
  const role = url.searchParams.get("role");
  if (!participantId || (role !== "buyer" && role !== "seller" && role !== "runner")) {
    return Response.json({ error: "invalid-query", message: "participantId and a valid role are required" }, { status: 400 });
  }
  return { participantId, role };
}

export async function loadParticipantHistory(
  tx: ArchiveTx,
  query: { participantId: string; role: "buyer" | "seller" | "runner" },
): Promise<ParticipantHistory> {
  const carts: ParticipantHistory["carts"] = [];
  const sales: ParticipantHistory["sales"] = [];

  if (query.role === "buyer") {
    const rows = await tx.select().from(cartsArchive)
      .where(eq(cartsArchive.buyerId, query.participantId))
      .orderBy(desc(cartsArchive.retiredAt)).limit(200);
    for (const row of rows) {
      const snapshot = CartSchema.parse(row.snapshot);
      carts.push({
        id: row.id,
        cartId: row.cartId,
        market: row.marketId,
        reason: row.reason as CartRetirementReason,
        products: snapshot.products,
        firstAcceptedAt: snapshot.firstAcceptedAt,
        deadline: snapshot.deadline,
        retiredAt: row.retiredAt.getTime(),
      });
    }
  }

  if (query.role === "seller") {
    const rows = await tx.select().from(archivedProducts)
      .where(and(eq(archivedProducts.sellerParticipantId, query.participantId), eq(archivedProducts.retirementReason, "accepted")))
      .orderBy(desc(archivedProducts.retiredAt)).limit(200);
    for (const row of rows) {
      const product = ProductSchema.parse(row.finalState);
      sales.push({
        productId: row.id,
        intentId: row.intentId,
        cartId: row.cartId,
        market: row.marketId,
        shopItem: product.shopItem,
        quantity: row.quantity,
        unit: product.unit,
        priceKobo: row.finalPriceKobo,
        soldAt: row.retiredAt.getTime(),
      });
    }
  }

  return ParticipantHistorySchema.parse({ carts, sales });
}

type CartRetirementReason = ParticipantHistory["carts"][number]["reason"];
