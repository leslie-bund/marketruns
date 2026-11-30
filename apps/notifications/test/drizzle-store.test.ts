import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import { DrizzleNotificationStore } from "../src/drizzle-store.js";

describe("DrizzleNotificationStore Ops recipient authorization", () => {
  it("selects only active operator/admin ids without participant or contact fields", async () => {
    type QueryChain = {
      from(): QueryChain;
      where(predicate: SQL): QueryChain;
      orderBy(): QueryChain;
      limit(): Promise<Array<{ id: string }>>;
    };
    const where = vi.fn<(predicate: SQL) => QueryChain>();
    const query: QueryChain = {
      from: vi.fn((): QueryChain => query),
      where: where.mockImplementation((): QueryChain => query),
      orderBy: vi.fn((): QueryChain => query),
      limit: vi.fn(async () => [{ id: "ops:operator" }, { id: "ops:admin" }]),
    };
    const select = vi.fn((selection: { id: unknown }) => {
      expect(Object.keys(selection)).toEqual(["id"]);
      return query;
    });
    const db = { select } as unknown as ConstructorParameters<typeof DrizzleNotificationStore>[0];
    const store = new DrizzleNotificationStore(db);

    await expect(store.activeOpsRecipientIds()).resolves.toEqual(["ops:operator", "ops:admin"]);

    expect(where).toHaveBeenCalledOnce();
    const predicate = where.mock.calls[0]?.[0];
    if (!predicate) throw new Error("Ops recipient predicate was not constructed");
    const compiled = new PgDialect().sqlToQuery(predicate);
    expect(compiled.params).toEqual(["operator", "admin", false]);
    expect(compiled.sql).toContain('"user"."role" in ($1, $2)');
    expect(compiled.sql).toContain('"user"."banned" = $3');
  });
});
