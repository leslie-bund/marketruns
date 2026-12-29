import { Hono } from "hono";
import { withArchiveDatabase, type ArchiveHttpEnvironment } from "../http/database.js";
import { loadParticipantHistory, parseParticipantHistoryQuery } from "../history.js";

export function participantRoutes(): Hono<ArchiveHttpEnvironment> {
  const app = new Hono<ArchiveHttpEnvironment>();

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
