/**
 * One-shot 아침 안부 요약 batch, for an OS scheduler (cron / systemd timer) next to the shared PostgreSQL:
 *
 *   DATABASE_URL=... npx tsx scripts/morning-batch.mts        # e.g. cron "0 7 * * *" with TZ=Asia/Seoul
 *
 * Creates today's rule drafts (idempotent per case per KST date) and, for tenants whose AI switch is on, queues
 * AI proposal jobs for the AI worker. Makes no network call itself. Alternatively set MORNING_BATCH_AT=07:00 on
 * scripts/ai-worker.mts to run it inside the worker. Logs are JSON lines with ids and counts only.
 */
import { openDb } from "../lib/server/db/client";
import { runMorningBatchAll } from "../lib/server/ai/morning-batch";

if (!process.env.DATABASE_URL) {
  console.error(JSON.stringify({ event: "refuse_start", reason: "DATABASE_URL is required (the in-memory demo database is not shared with the app)" }));
  process.exit(1);
}
const db = await openDb({ migrate: false });
const log = (event: string, data: Record<string, unknown>) => console.log(JSON.stringify({ at: new Date().toISOString(), event, ...data }));
try {
  const results = await runMorningBatchAll(db, { log });
  process.exitCode = results.some((r) => (r.skipped.error ?? 0) > 0) ? 2 : 0;
} finally {
  await db.close();
}
