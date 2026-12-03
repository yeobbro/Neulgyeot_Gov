/**
 * 아침 안부 요약 batch on real PostgreSQL: runs under the non-owner app role with RLS (withTenant), and two batch
 * runs at the same time (pooled connections) still create exactly one draft and one AI job per wearer per day.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { runMorningBatch } from "../../lib/server/ai/morning-batch";
import type { Db } from "../../lib/server/db/client";
import { seed } from "../../lib/server/db/seed";
import { createTestDb, SKIP, type TestDb } from "./pg-helpers";

let t: TestDb;
let db: Db;
before(async () => {
  if (SKIP) return;
  process.env.DATABASE_POOL_MAX = "8";
  t = await createTestDb();
  db = t.db;
  await db.transaction((tx) => seed(tx));
  await db.query(`UPDATE tenant_settings SET ai_enabled = true WHERE tenant_id = 'tn_gaon'`);
});
after(async () => {
  if (!SKIP) await t.drop();
});

test("concurrent batch runs → one draft and one AI job per ring wearer", { skip: SKIP }, async () => {
  const runs = await Promise.all([1, 2, 3].map(() => runMorningBatch(db, { tenantId: "tn_gaon" })));
  assert.equal(runs.reduce((a, r) => a + r.created, 0), 3, JSON.stringify(runs));
  assert.equal(runs.reduce((a, r) => a + (r.skipped.error ?? 0), 0), 0);
  const drafts = await db.query<{ case_id: string }>(`SELECT case_id FROM ai_drafts WHERE kind = 'morning_check' ORDER BY case_id`);
  assert.deepEqual(drafts.map((d) => d.case_id), ["case_15", "case_16", "case_17"]);
  const jobs = await db.query(`SELECT 1 FROM ai_jobs j JOIN ai_drafts d ON d.id = j.draft_id WHERE d.kind = 'morning_check'`);
  assert.equal(jobs.length, 3);
});
