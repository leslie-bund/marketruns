import { Hono } from "hono";
import { withArchiveDatabase, type ArchiveHttpEnvironment } from "../http/database.js";
import { loadParticipantHistory, parseParticipantHistoryQuery } from "../history.js";
import { loadReputation, parseReputationQuery } from "../reputation.js";

export function participantRoutes(): Hono<ArchiveHttpEnvironment> {
  const app = new Hono<ArchiveHttpEnvironment>();

  app.get("/reputation", async (c) => {
    const parsed = parseReputationQuery(new URL(c.req.url));
    if (parsed instanceof Response) return parsed;
    const reputation = await withArchiveDatabase(c, async (db) =>
      db.transaction(async (tx) => loadReputation(tx, parsed.participantId, parsed.role)),
    );
    return Response.json(reputation);
  });

  app.get("/participant/history", async (c) => {
    const parsed = parseParticipantHistoryQuery(new URL(c.req.url));
    if (parsed instanceof Response) return parsed;
    const history = await withArchiveDatabase(c, async (db) =>
      db.transaction(async (tx) => loadParticipantHistory(tx, parsed)),
    );
    return Response.json(history);
  });

  return app;
}
