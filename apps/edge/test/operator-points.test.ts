import { describe, expect, it } from "vitest";
import { PgDialect, type SQL } from "drizzle-orm/pg-core";
import type { LogisticsDatabase } from "../src/logistics/db.js";
import { PostgresLogisticsRepository } from "../src/logistics/repository.js";

const NOW = Date.UTC(2027, 0, 15, 12);
const dialect = new PgDialect();

function compiled(query: SQL): { sql: string; params: unknown[] } {
  const value = dialect.sqlToQuery(query);
  return { sql: value.sql.replace(/\s+/g, " ").trim(), params: value.params };
}

async function rejection(promise: Promise<unknown>) {
  return promise.then(
    () => { throw new Error("Expected the operation to fail"); },
    (cause: unknown) => cause as { status?: number; code?: string; message?: string },
  );
}

describe("Operator Point mapping repository", () => {
  it("lists only Points mapped to the operator's Organization for the linked user", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db = {
      execute: async (query: SQL) => {
        queries.push(compiled(query));
        return [
          { id: "point:ikeja", name: "Ikeja Sortation", kind: "sortation", operational_state: "active", market_ids: ["market:a"] },
        ];
      },
    } as unknown as LogisticsDatabase;
    const points = await new PostgresLogisticsRepository(db).listOperatorPoints("user:one", "organization:amina");
    expect(points).toEqual([
      { id: "point:ikeja", name: "Ikeja Sortation", kind: "sortation", operationalState: "active", marketIds: ["market:a"] },
    ]);
    expect(queries[0]?.sql).toContain("JOIN operator_member member ON member.user_id = link.user_id");
    expect(queries[0]?.sql).toContain("JOIN logistics_network_points p ON p.organization_id = member.organization_id");
    expect(queries[0]?.sql).toContain("WHERE link.user_id =");
    expect(queries[0]?.sql).toContain("AND member.organization_id =");
    expect(queries[0]?.params).toContain("user:one");
    expect(queries[0]?.params).toContain("organization:amina");
  });

  it("binds an unassigned Point to the Organization and records an idempotent outbox event", async () => {
    const queries: string[] = [];
    const tx = {
      execute: async (query: SQL) => {
        const text = compiled(query).sql;
        queries.push(text);
        if (text.startsWith("SELECT id, name, kind, organization_id FROM logistics_network_points")) {
          return [{ id: "point:ikeja", name: "Ikeja Sortation", kind: "sortation", organization_id: null }];
        }
        return [];
      },
    };
    const db = {
      transaction: async <T>(callback: (executor: typeof tx) => Promise<T>) => callback(tx),
    } as unknown as LogisticsDatabase;
    const binding = await new PostgresLogisticsRepository(db).bindPointToOrganization(
      { kind: "ops", id: "ops:admin" },
      "point:ikeja",
      "organization:amina",
      NOW,
    );
    expect(binding).toEqual({
      pointId: "point:ikeja",
      organizationId: "organization:amina",
      name: "Ikeja Sortation",
      kind: "sortation",
      alreadyBound: false,
    });
    expect(queries.some((query) => query.includes("UPDATE logistics_network_points SET organization_id"))).toBe(true);
    expect(queries.some((query) => query.includes("INSERT INTO fulfillment_outbox"))).toBe(true);
    expect(queries.findIndex((query) => query.includes("FOR UPDATE"))).toBeLessThan(queries.findIndex((query) => query.includes("UPDATE logistics_network_points")));
    expect(queries.findIndex((query) => query.includes("UPDATE logistics_network_points"))).toBeLessThan(queries.findIndex((query) => query.includes("INSERT INTO fulfillment_outbox")));
  });

  it("keeps an already-mapped Point idempotent for the same Organization", async () => {
    const queries: string[] = [];
    const tx = {
      execute: async (query: SQL) => {
        const text = compiled(query).sql;
        queries.push(text);
        if (text.startsWith("SELECT id, name, kind, organization_id FROM logistics_network_points")) {
          return [{ id: "point:ikeja", name: "Ikeja Sortation", kind: "sortation", organization_id: "organization:amina" }];
        }
        return [];
      },
    };
    const db = {
      transaction: async <T>(callback: (executor: typeof tx) => Promise<T>) => callback(tx),
    } as unknown as LogisticsDatabase;
    const binding = await new PostgresLogisticsRepository(db).bindPointToOrganization(
      { kind: "ops", id: "ops:admin" },
      "point:ikeja",
      "organization:amina",
      NOW,
    );
    expect(binding).toMatchObject({ pointId: "point:ikeja", organizationId: "organization:amina", alreadyBound: true });
    expect(queries.some((query) => query.includes("UPDATE logistics_network_points"))).toBe(false);
  });

  it("refuses to reassign a Point mapped to another Organization", async () => {
    const queries: string[] = [];
    const tx = {
      execute: async (query: SQL) => {
        const text = compiled(query).sql;
        queries.push(text);
        if (text.startsWith("SELECT id, name, kind, organization_id FROM logistics_network_points")) {
          return [{ id: "point:ikeja", name: "Ikeja Sortation", kind: "sortation", organization_id: "organization:other" }];
        }
        return [];
      },
    };
    const db = {
      transaction: async <T>(callback: (executor: typeof tx) => Promise<T>) => callback(tx),
    } as unknown as LogisticsDatabase;
    const error = await rejection(new PostgresLogisticsRepository(db).bindPointToOrganization(
      { kind: "ops", id: "ops:admin" },
      "point:ikeja",
      "organization:amina",
      NOW,
    ));
    expect(error).toMatchObject({ status: 409, code: "point-organization-conflict" });
    expect(queries.some((query) => query.includes("UPDATE logistics_network_points"))).toBe(false);
    expect(queries.some((query) => query.includes("INSERT INTO fulfillment_outbox"))).toBe(false);
  });

  it("returns 404 when the Point does not exist", async () => {
    const tx = { execute: async () => [] };
    const db = {
      transaction: async <T>(callback: (executor: typeof tx) => Promise<T>) => callback(tx),
    } as unknown as LogisticsDatabase;
    const error = await rejection(new PostgresLogisticsRepository(db).bindPointToOrganization(
      { kind: "ops", id: "ops:admin" },
      "point:missing",
      "organization:amina",
      NOW,
    ));
    expect(error).toMatchObject({ status: 404, code: "not-found" });
  });
});
