import { RequestIdSchema } from "@market-runs/proto";
import { createDatabase } from "./db.js";
import type { Env } from "./env.js";
import { createArchiveApp } from "./http.js";
import { cleanupExpiredRetainedMedia } from "./media-retention.js";
import { cleanupExpiredMusterEvidence } from "./muster-retention.js";
import { handleArchiveQueue } from "./queue.js";

const app = createArchiveApp();

function resolveRequestId(header: string | null): string {
  return header !== null && RequestIdSchema.safeParse(header).success ? header : crypto.randomUUID();
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const started = Date.now();
    const requestId = resolveRequestId(request.headers.get("x-request-id"));
    let status = 500;
    try {
      const response = await app.fetch(request, env);
      status = response.status;
      try {
        response.headers.set("x-request-id", requestId);
      } catch {
        // Immutable headers still receive the same request log.
      }
      return response;
    } finally {
      console.log(JSON.stringify({
        requestId,
        method: request.method,
        path: new URL(request.url).pathname,
        status,
        ms: Date.now() - started,
      }));
    }
  },

  async queue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
    await handleArchiveQueue(batch, env);
  },

  async scheduled(_event: ScheduledEvent, env: Env): Promise<void> {
    if (!env.ARCHIVE_BUCKET) return;
    const { db, client } = createDatabase(env);
    try {
      const result = await cleanupExpiredRetainedMedia(db, env.ARCHIVE_BUCKET);
      const muster = await cleanupExpiredMusterEvidence(db, env.ARCHIVE_BUCKET);
      console.log(JSON.stringify({ event: "archive.retained_media_cleanup", ...result }));
      console.log(JSON.stringify({ event: "archive.muster_evidence_cleanup", ...muster }));
    } finally {
      await client.end();
    }
  },
};
