/**
 * 확인 우선순위 on the control board (in-memory DB, synthetic seed).
 * case_15: changes on several metrics for 2 days (signals open). case_17: fewer steps + longer sleep for 3 days, below every
 * single-rule threshold (no signal). case_16: steady.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { controlOverview } from "../../lib/server/services/control";
import { asActor, DEMO_USERS, freshDb } from "../helpers";

test("control board ranks daily-sync wearers by priority, marks 'today first', and shows reasons", async () => {
  const db = await freshDb();
  const o = await asActor(db, DEMO_USERS.admin, (tx, actor) => controlOverview(tx, actor));
  assert.deepEqual(o.morning.map((m) => [m.rank, m.caseId, m.todayCheck]), [[1, "case_15", true], [2, "case_17", true], [3, "case_16", false]]);
  const [m15, m17, m16] = o.morning;
  assert.ok(m15.priority.total > m17.priority.total && m17.priority.total > 0);
  assert.deepEqual(m15.priority.patterns.map((p) => p.key), ["body_change", "activity_withdrawal"]);
  // the score surfaces a slow change that no single rule flagged
  assert.equal(m17.openSignals, 0);
  assert.match(m17.priority.reasons[0], /^활동 위축: /);
  assert.ok(m17.priority.reasons.some((r) => /수면 시간 .*평소 5시간 40분보다 \+\d+분 \(3일째\)/.test(r)), JSON.stringify(m17.priority.reasons));
  assert.deepEqual([m16.priority.status, m16.priority.total, m16.priority.reasons], ["scored", 0, ["평소와 비슷합니다."]]);
});

test("consent narrowed to wear only: nothing is compared, the row drops to the bottom", async () => {
  const db = await freshDb();
  await db.query(`UPDATE wearable_consents SET metrics = ARRAY['wear'] WHERE case_id = 'case_15'`);
  const o = await asActor(db, DEMO_USERS.admin, (tx, actor) => controlOverview(tx, actor));
  const m15 = o.morning.find((m) => m.caseId === "case_15")!;
  assert.equal(m15.priority.total, 0);
  assert.equal(m15.priority.items.length, 0);
  assert.ok(m15.priority.notConsented.includes("안정 시 심박"));
  assert.equal(o.morning[0].caseId, "case_17");
});
