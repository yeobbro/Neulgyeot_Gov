/**
 * 아침 안부 요약 일괄 생성 (morning batch). In-memory DB, synthetic seed: ring (daily-sync) wearers are
 * case_15 / case_17 (이하늘) and case_16 (박도윤); every other device is real-time and is skipped.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { isPastToday, nextRunAt, parseBatchTime, runMorningBatch, runMorningBatchAll } from "../../lib/server/ai/morning-batch";
import { controlOverview } from "../../lib/server/services/control";
import { generateDraft } from "../../lib/server/services/ai";
import { asActor, DEMO_TENANT, DEMO_USERS, freshDb, OTHER_TENANT } from "../helpers";

const RINGS = ["case_15", "case_16", "case_17"];

test("batch prepares one rule draft per ring wearer, as the primary worker, marked as prepared by the system", async () => {
  const db = await freshDb();
  const r = await runMorningBatch(db, { tenantId: DEMO_TENANT });
  assert.equal(r.candidates, 3);
  assert.equal(r.created, 3, JSON.stringify(r));
  assert.equal(r.aiQueued, 0, "AI switch is off in the seed → rule drafts only");
  assert.ok((r.skipped.realtime_device ?? 0) > 0);

  const rows = await db.query<any>(
    `SELECT case_id, created_by, engine, status, content->>'origin' AS origin FROM ai_drafts WHERE id = ANY($1) ORDER BY case_id`, [r.draftIds]);
  assert.deepEqual(rows.map((x) => x.case_id), RINGS);
  for (const x of rows) assert.deepEqual([x.engine, x.status, x.origin], ["rules", "draft", "morning_batch"]);
  assert.deepEqual(rows.map((x) => x.created_by), [DEMO_USERS.cmHaesol, DEMO_USERS.cmMaru, DEMO_USERS.cmHaesol]);

  // audit: the system acted (no actor), on behalf of the worker
  const [a] = await db.query<any>(`SELECT actor_id, meta FROM audit_logs WHERE action = 'ai.generate' AND entity_id = $1`, [r.draftIds[0]]);
  assert.equal(a.actor_id, null);
  const meta = typeof a.meta === "string" ? JSON.parse(a.meta) : a.meta;
  assert.equal(meta.origin, "morning_batch");
  assert.equal(meta.onBehalfOf, DEMO_USERS.cmHaesol);

  // idempotent per case per day
  const again = await runMorningBatch(db, { tenantId: DEMO_TENANT });
  assert.equal(again.created, 0);
  assert.equal(again.skipped.already_exists, 3);
});

test("a draft the worker already made by hand today is not duplicated; an inactive worker's cases are skipped", async () => {
  const db = await freshDb();
  await asActor(db, DEMO_USERS.cmMaru, (tx, actor) => generateDraft(tx, actor, { kind: "morning_check", caseId: "case_16" }));
  await db.query(`UPDATE users SET is_active = false WHERE id = $1`, [DEMO_USERS.cmHaesol]);
  const r = await runMorningBatch(db, { tenantId: DEMO_TENANT });
  assert.equal(r.created, 0);
  assert.equal(r.skipped.already_exists, 1);
  assert.equal(r.skipped.worker_inactive, 2);
});

test("a worker who lost access to the case gets no draft for it (their own authorisation is used)", async () => {
  const db = await freshDb();
  // case_16 moves outside 박도윤's region scope while they stay its primary worker
  await db.query(`DELETE FROM user_region_scopes WHERE user_id = $1`, [DEMO_USERS.cmMaru]);
  await db.query(`INSERT INTO user_region_scopes (tenant_id, user_id, region_unit_id) VALUES ('tn_gaon', $1, 'rg_haesol')`, [DEMO_USERS.cmMaru]);
  const r = await runMorningBatch(db, { tenantId: DEMO_TENANT });
  assert.equal(r.skipped.not_permitted, 1, JSON.stringify(r));
  assert.equal(r.created, 2);
});

test("AI switch on → an AI proposal job is queued per draft, requested by the worker, with a per-day key", async () => {
  const db = await freshDb();
  await db.query(`UPDATE tenant_settings SET ai_enabled = true WHERE tenant_id = $1`, [DEMO_TENANT]);
  const r = await runMorningBatch(db, { tenantId: DEMO_TENANT });
  assert.equal(r.aiQueued, 3);
  const jobs = await db.query<any>(`SELECT draft_id, requested_by, idempotency_key, status FROM ai_jobs WHERE draft_id = ANY($1) ORDER BY idempotency_key`, [r.draftIds]);
  assert.equal(jobs.length, 3);
  assert.deepEqual(jobs.map((j) => j.status), ["pending", "pending", "pending"]);
  assert.match(jobs[0].idempotency_key, new RegExp(`^morning:case_15:${r.date}$`));
  assert.equal(jobs[0].requested_by, DEMO_USERS.cmHaesol);
  const q = await runMorningBatch(db, { tenantId: DEMO_TENANT, queueAi: false });
  assert.equal(q.aiQueued, 0);
});

test("tenants are separate: running for another tenant creates nothing for this one", async () => {
  const db = await freshDb();
  const other = await runMorningBatch(db, { tenantId: OTHER_TENANT });
  assert.equal(other.created, 0);
  assert.equal((await db.query(`SELECT 1 FROM ai_drafts WHERE kind = 'morning_check'`)).length, 0);
  const all = await runMorningBatchAll(db, { tenants: async () => [DEMO_TENANT, OTHER_TENANT] });
  assert.deepEqual(all.map((x) => x.created), [3, 0]);
});

test("control board shows today's draft state per wearer", async () => {
  const db = await freshDb();
  await runMorningBatch(db, { tenantId: DEMO_TENANT });
  const o = await asActor(db, DEMO_USERS.cmHaesol, (tx, actor) => controlOverview(tx, actor));
  const m15 = o.morning.find((m) => m.caseId === "case_15")!;
  assert.deepEqual({ state: m15.todayDraft?.state, auto: m15.todayDraft?.auto, ai: m15.todayDraft?.ai }, { state: "ready", auto: true, ai: false });
});

test("schedule time: HH:MM in KST, next run strictly in the future, catch-up after the time has passed", () => {
  assert.throws(() => parseBatchTime("7:00"));
  assert.throws(() => parseBatchTime("24:00"));
  // 2026-12-02 21:30Z = 2026-12-03 06:30 KST
  const before = new Date("2026-12-02T21:30:00Z");
  assert.equal(nextRunAt(before, "07:00").toISOString(), "2026-12-02T22:00:00.000Z");
  assert.equal(isPastToday(before, "07:00"), false);
  // 2026-12-02 23:00Z = 08:00 KST → today's run has passed; next is tomorrow 07:00 KST
  const after = new Date("2026-12-02T23:00:00Z");
  assert.equal(isPastToday(after, "07:00"), true);
  assert.equal(nextRunAt(after, "07:00").toISOString(), "2026-12-03T22:00:00.000Z");
  // across the UTC date line: 2026-12-02 16:00Z = 2026-12-03 01:00 KST
  assert.equal(nextRunAt(new Date("2026-12-02T16:00:00Z"), "07:00").toISOString(), "2026-12-02T22:00:00.000Z");
});
