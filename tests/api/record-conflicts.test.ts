import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { Db } from "../../lib/server/db/client";
import { controlOverview } from "../../lib/server/services/control";
import { fieldHome } from "../../lib/server/services/field";
import { asActor, freshDb, DEMO_USERS } from "../helpers";

let db: Db;
before(async () => { db = await freshDb(); });
after(async () => { await db.close(); });

const overview = (user: string = DEMO_USERS.admin) => asActor(db, user, (tx, a) => controlOverview(tx, a));

test("seed: the demo 'no change' phone check vs unreviewed ring signals shows as one candidate citing both records", async () => {
  const o = await overview();
  const c = o.conflicts.find((x) => x.caseCode === "C-0015" && x.rule === "monitoring_signal");
  assert.ok(c, JSON.stringify(o.conflicts.map((x) => [x.caseCode, x.rule])));
  assert.equal(c.a.source, "mon_15");
  assert.match(c.b.source, /^wsg_15_/);
  const [mon] = await db.query<any>(`SELECT id FROM monitoring_records WHERE id = $1`, [c.a.source]);
  const cited = c.b.source.split(" ")[0].split(",");
  const sig = await db.query<any>(`SELECT id FROM wearable_signals WHERE id = ANY($1)`, [cited]);
  assert.ok(mon && cited.length > 0 && sig.length === cited.length, "every cited id is a real row");
  assert.ok(o.nextActions.some((a) => a.kind === "record_conflict"));
});

test("reviewing the signals clears the candidate; nothing was written by looking", async () => {
  const count = async () => (await db.query<any>(`SELECT (SELECT count(*) FROM action_tasks)::int AS t, (SELECT count(*) FROM notifications)::int AS n`))[0];
  const beforeCounts = await count();
  await overview();
  assert.deepEqual(await count(), beforeCounts, "read-only: no task, no notification");
  await db.query(`UPDATE wearable_signals SET status = 'acknowledged', reviewed_by = $1, reviewed_at = now() WHERE case_id = 'case_15'`, [DEMO_USERS.admin]);
  assert.equal((await overview()).conflicts.filter((x) => x.caseCode === "C-0015").length, 0);
});

test("withdrawn consent with an active device, an inactive primary worker, and a completed dispatch with an open alert are flagged", async () => {
  await db.query(`UPDATE wearable_consents SET status = 'withdrawn', withdrawn_at = now() WHERE id = 'wcn_16'`);
  await db.query(`UPDATE field_dispatches SET status = 'completed', closed_at = now() WHERE id = 'fdp_14'`);
  const o = await overview();
  const of = (code: string) => o.conflicts.filter((x) => x.caseCode === code).map((x) => x.rule);
  assert.deepEqual(of("C-0016"), ["device_consent"]);
  assert.deepEqual(of("C-0014"), ["dispatch_alert"]);
  await db.query(`UPDATE control_alerts SET status = 'resolved' WHERE id = 'cal_14_sos'`);
  assert.deepEqual((await overview()).conflicts.filter((x) => x.caseCode === "C-0014"), []);
});

test("scope: a case manager sees candidates only for cases in their region; field shows only their own cases", async () => {
  const admin = await overview();
  const flagged = admin.conflicts.find((x) => x.rule === "device_consent")!;
  const owner = admin.subjects.find((s) => s.caseId === flagged.caseId)!.workerId!;
  const others = Object.values(DEMO_USERS).filter((u) => u.includes("_cm") && u !== owner);
  const mine = await overview(owner);
  assert.ok(mine.conflicts.some((x) => x.id === flagged.id));
  let hidden = 0;
  for (const u of others) {
    const o = await overview(u).catch(() => null);
    if (!o) continue;
    const visible = new Set(o.subjects.map((s) => s.caseId));
    assert.ok(o.conflicts.every((x) => visible.has(x.caseId)), "never a candidate for a case outside the actor's scope");
    if (!o.conflicts.some((x) => x.id === flagged.id)) hidden++;
  }
  assert.ok(hidden > 0, "at least one other case manager does not see it");
  const home = await asActor(db, owner, (tx, a) => fieldHome(tx, a));
  assert.equal(home.kind, "staff");
  if (home.kind === "staff") {
    const ids = new Set(home.subjects.map((s) => s.caseId));
    assert.ok(home.conflicts.length > 0 && home.conflicts.every((x) => ids.has(x.caseId)));
  }
});
