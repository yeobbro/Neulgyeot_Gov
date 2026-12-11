import { test } from "node:test";
import assert from "node:assert/strict";
import { CONFLICT_THRESHOLDS, caseConflicts, type ConflictInput } from "../../lib/domain/record-conflicts";
import { nextActions, type NextActionInput } from "../../lib/domain/next-actions";

const base = (o: Partial<ConflictInput> = {}): ConflictInput => ({
  caseId: "case_x", today: "2026-12-11", devicesWithoutConsent: [], inactiveWorker: null, monitoring: null, openSignals: [], latestSummary: null,
  approvedMorning: null, completedDispatchOpenAlert: [], ...o,
});
const rules = (i: ConflictInput) => caseConflicts(i).map((c) => c.rule);

test("no records, or records that agree → no candidates", () => {
  assert.deepEqual(caseConflicts(base()), []);
  assert.deepEqual(rules(base({
    monitoring: { id: "mon_1", checkedDate: "2026-12-10", statusChange: "", planChangeNeeded: false },
    latestSummary: { id: "wds_1", date: "2026-12-10", wearMinutes: 1300, steps: 3200, receivedAt: "2026-12-11T00:10:00Z" },
    approvedMorning: { draftId: "aid_1", approvedAt: "2026-12-11T01:00:00Z" },
  })), []);
});

test("monitoring 'no change' vs unreviewed signals: only signals known at check time, only a recent check, only when nothing was noted", () => {
  const mon = { id: "mon_1", checkedDate: "2026-12-10", statusChange: "", planChangeNeeded: false };
  const sig = (date: string) => ({ id: `wsg_${date}`, date, message: "활동량 감소" });
  const [c] = caseConflicts(base({ monitoring: mon, openSignals: [sig("2026-12-09"), sig("2026-12-11"), sig("2026-12-01")] }));
  assert.equal(c.rule, "monitoring_signal");
  assert.equal(c.a.source, "mon_1");
  assert.equal(c.b.source, "wsg_2026-12-09", "a signal after the check, or long before it, is not held against the record");
  assert.ok(c.caveat.length > 0 && c.href.includes("case_x"));
  const [long] = caseConflicts(base({ monitoring: mon, openSignals: ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"].map(sig) }));
  assert.equal(long.b.source, "wsg_2026-12-09,wsg_2026-12-10 외 2건", "a long list shows the latest two and the count");
  assert.deepEqual(rules(base({ monitoring: { ...mon, statusChange: "걸음이 느려짐" }, openSignals: [sig("2026-12-09")] })), []);
  assert.deepEqual(rules(base({ monitoring: { ...mon, planChangeNeeded: true }, openSignals: [sig("2026-12-09")] })), []);
  const old = "2026-12-01";
  assert.ok(CONFLICT_THRESHOLDS.monitoringLookbackDays < 10);
  assert.deepEqual(rules(base({ monitoring: { ...mon, checkedDate: old }, openSignals: [sig("2026-11-30")] })), []);
});

test("wear time vs steps: both thresholds must be crossed; a missing step count is not a conflict", () => {
  const s = (wearMinutes: number, steps: number | null) => base({ latestSummary: { id: "wds_1", date: "2026-12-10", wearMinutes, steps, receivedAt: "2026-12-11T00:10:00Z" } });
  assert.deepEqual(rules(s(20, 4800)), ["wear_steps"]);
  assert.deepEqual(rules(s(20, 300)), []);
  assert.deepEqual(rules(s(600, 4800)), []);
  assert.deepEqual(rules(s(20, null)), []);
});

test("consent, worker, late data and dispatch rules each name both records by id", () => {
  const all = caseConflicts(base({
    devicesWithoutConsent: [{ deviceId: "wdv_1", consentId: "wcn_1", consentStatus: "withdrawn", withdrawnAt: "2026-12-09T03:00:00Z" }],
    inactiveWorker: { userId: "usr_1", name: "담당자A" },
    latestSummary: { id: "wds_1", date: "2026-12-10", wearMinutes: 1300, steps: 3000, receivedAt: "2026-12-11T03:00:00Z" },
    approvedMorning: { draftId: "aid_1", approvedAt: "2026-12-11T01:00:00Z" },
    completedDispatchOpenAlert: [{ dispatchId: "fdp_1", closedAt: "2026-12-11T02:00:00Z", alertId: "cal_1", alertStatus: "in_progress", alertMessage: "SOS 호출" }],
  }));
  assert.deepEqual(all.map((c) => c.rule), ["device_consent", "worker_inactive", "summary_after_approval", "dispatch_alert"]);
  for (const c of all) {
    assert.ok(c.a.source && c.b.source, `${c.rule} cites both records`);
    assert.ok(c.caveat, `${c.rule} says why they may differ`);
    assert.doesNotMatch(`${c.title}${c.caveat}`, /틀렸습니다|오류입니다|잘못/, "never says which record is wrong");
  }
  assert.equal(new Set(all.map((c) => c.id)).size, all.length);
});

const na = (o: Partial<NextActionInput> = {}): NextActionInput => ({ actorId: "me", feed: [], dispatches: [], morning: [], conflicts: [], nameOf: () => "가명", ...o });

test("next actions: fixed work order, own dispatches only, handled alerts skipped", () => {
  assert.deepEqual(nextActions(na()), []);
  const list = nextActions(na({
    feed: [
      { id: "a1", source: "alert", caseId: "c1", severity: "caution", status: "open", message: "측정값 주의 범위", name: "가명 A" },
      { id: "a2", source: "alert", caseId: "c2", severity: "urgent", status: "open", message: "SOS 호출", name: "가명 B" },
      { id: "a3", source: "alert", caseId: "c3", severity: "urgent", status: "in_progress", message: "낙상 감지", name: "가명 C" },
      { id: "s1", source: "signal", caseId: "c4", severity: "caution", status: "open", message: "활동량 감소", name: "가명 D" },
    ],
    dispatches: [
      { id: "d1", caseId: "c2", name: "가명 B", status: "requested", assigneeId: "me" },
      { id: "d2", caseId: "c5", name: "가명 E", status: "requested", assigneeId: "other" },
      { id: "d3", caseId: "c6", name: "가명 F", status: "completed", assigneeId: "me" },
    ],
    morning: [
      { caseId: "c4", name: "가명 D", todayCheck: true, openSignals: 2, todayDraft: { id: "g1", state: "ready" }, priority: { reasons: ["걸음 수가 평소보다 적음"] } },
      { caseId: "c7", name: "가명 G", todayCheck: false, openSignals: 0, todayDraft: { id: "g2", state: "approved" }, priority: null },
    ],
    conflicts: [{ id: "x", caseId: "c4", title: "기록이 다릅니다", href: "/cases/c4" }],
  }));
  assert.deepEqual(list.map((a) => a.kind), ["urgent_alert", "my_dispatch", "caution_alert", "check_first", "morning_review", "record_conflict"]);
  assert.deepEqual(list.map((a) => a.id), ["alert:a2", "dispatch:d1", "alert:a1", "first:c4", "morning", "conflicts"]);
  assert.equal(list[3].reason, "걸음 수가 평소보다 적음");
  assert.match(list[4].title, /1건/);
});
