import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { Db } from "../../lib/server/db/client";
import * as visitRoute from "../../app/api/visits/[id]/route";
import * as dispatchStatus from "../../app/api/dispatches/[id]/route";
import { fieldHome } from "../../lib/server/services/field";
import { asActor, call, freshDb, DEMO_USERS } from "../helpers";

let db: Db;
before(async () => { db = await freshDb(); });
after(async () => { await db.close(); });

const home = (user: string) => asActor(db, user, (tx, a) => fieldHome(tx, a));

test("provider staff see only their organisation's visits today — no readings, alerts or locations", async () => {
  const h = await home(DEMO_USERS.providerMeal);
  assert.equal(h.kind, "provider");
  assert.ok(h.visits.length > 0);
  const [pv] = await db.query<any>(`SELECT name FROM service_providers WHERE id = 'pv_meal'`);
  assert.ok(h.visits.every((v) => v.provider === pv.name));
  const json = JSON.stringify(h);
  for (const banned of ["heartRate", "bodyTempC", "spo2", "latitude", "lat\"", "openAlerts", "location"]) assert.ok(!json.includes(banned), `provider payload must not contain ${banned}`);
  await assert.rejects(home(DEMO_USERS.auditor));
});

test("visit check-in: own visits only, start → complete, missed needs a reason and notifies the worker", async () => {
  const [mine] = await db.query<any>(`SELECT id FROM service_visits WHERE provider_id = 'pv_meal' AND status = 'scheduled' LIMIT 1`);
  const [other] = await db.query<any>(`SELECT id FROM service_visits WHERE provider_id <> 'pv_meal' AND status = 'scheduled' LIMIT 1`);
  assert.equal((await call(visitRoute.POST, { as: DEMO_USERS.providerMeal, params: { id: other.id }, body: { status: "in_progress" } })).status, 404);
  assert.equal((await call(visitRoute.POST, { as: DEMO_USERS.providerMeal, params: { id: mine.id }, body: { status: "completed" } })).status, 409, "must start first");
  assert.equal((await call(visitRoute.POST, { as: DEMO_USERS.providerMeal, params: { id: mine.id }, body: { status: "in_progress" } })).status, 200);
  assert.equal((await call(visitRoute.POST, { as: DEMO_USERS.providerMeal, params: { id: mine.id }, body: { status: "completed", note: "식사 배달, 상태 양호" } })).status, 200);
  const [v] = await db.query<any>(`SELECT status, note, started_at, completed_at, updated_by FROM service_visits WHERE id = $1`, [mine.id]);
  assert.deepEqual([v.status, v.note, Boolean(v.started_at), Boolean(v.completed_at), v.updated_by], ["completed", "식사 배달, 상태 양호", true, true, DEMO_USERS.providerMeal]);

  // missed: reason required; the case's primary worker is notified
  const [m] = await db.query<any>(`SELECT v.id, c.primary_worker_id FROM service_visits v JOIN care_cases c ON c.id = v.case_id
                                   WHERE v.provider_id = 'pv_home' AND v.status = 'scheduled' LIMIT 1`);
  const [pvHomeUser] = await db.query<any>(`SELECT 1 FROM users WHERE provider_id = 'pv_home'`);
  const as = pvHomeUser ? undefined : DEMO_USERS.admin; // no provider user for pv_home in the seed → staff with case write may record it
  assert.equal((await call(visitRoute.POST, { as: as ?? DEMO_USERS.admin, params: { id: m.id }, body: { status: "missed" } })).status, 400);
  assert.equal((await call(visitRoute.POST, { as: as ?? DEMO_USERS.admin, params: { id: m.id }, body: { status: "missed", missedReason: "부재중, 전화 3회 미응답" } })).status, 200);
  const [n] = await db.query<any>(`SELECT count(*)::int AS n FROM notifications WHERE kind = 'visit_missed' AND user_id = $1`, [m.primary_worker_id]);
  assert.equal(n.n, 1);
  // a case manager of another region cannot check in that visit
  const [haesolVisit] = await db.query<any>(`SELECT v.id FROM service_visits v JOIN care_cases c ON c.id = v.case_id WHERE c.region_unit_id IN ('rg_haesol','rg_daon') AND v.status = 'scheduled' LIMIT 1`);
  if (haesolVisit) assert.equal((await call(visitRoute.POST, { as: DEMO_USERS.cmMaru, params: { id: haesolVisit.id }, body: { status: "in_progress" } })).status, 404);
});

test("case manager: own dispatches and subjects only; completing a dispatch writes the field note as a 방문 상담 기록", async () => {
  const h = await home(DEMO_USERS.cmMaru);
  assert.equal(h.kind, "staff");
  if (h.kind !== "staff") return;
  assert.ok(h.subjects.length > 0 && h.subjects.every((s) => s.workerId === DEMO_USERS.cmMaru));
  assert.ok(h.dispatches.length > 0 && h.dispatches.every((d) => d.assigneeId === DEMO_USERS.cmMaru));
  assert.ok(["urgent", "caution"].includes(h.subjects[0].status), "most urgent first");
  const d = h.dispatches.find((x) => x.status === "accepted")!;
  assert.equal((await call(dispatchStatus.POST, { as: DEMO_USERS.cmMaru, params: { id: d.id }, body: { status: "on_site" } })).status, 200);
  const r = await call(dispatchStatus.POST, { as: DEMO_USERS.cmMaru, params: { id: d.id }, body: { status: "completed", note: "의식·거동 양호, SOS 오조작으로 확인" } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const [rec] = await db.query<any>(`SELECT record_type, body, author_id FROM case_records WHERE id = $1`, [r.json.recordId]);
  assert.equal(rec.record_type, "visit");
  assert.match(rec.body, /현장 확인: 의식·거동 양호/);
  assert.equal(rec.author_id, DEMO_USERS.cmMaru);
  const [log] = await db.query<any>(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'field.view'`);
  assert.ok(log.n >= 1);
});
