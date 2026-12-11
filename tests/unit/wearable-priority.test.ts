import assert from "node:assert/strict";
import { test } from "node:test";
import { FORBIDDEN_PATTERNS } from "../../lib/domain/ai-draft";
import type { DailySummary } from "../../lib/domain/wearable";
import { comparePriority, priorityFor, PRIORITY_RULES, todayCheckFlags, type PriorityResult } from "../../lib/domain/wearable-priority";

const ALL = ["wear", "activity", "sleep", "heart_rate", "hrv", "skin_temp", "stress", "vitality", "spo2"];
const TODAY = "2026-12-11";
const date = (back: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) - back * 86_400_000).toISOString().slice(0, 10);

/** Steady usual days 1..n days before today; `over` changes days by how many days back they are. */
function history(n = 16, over: (back: number) => Partial<DailySummary> = () => ({})): DailySummary[] {
  const out: DailySummary[] = [];
  for (let back = n; back >= 1; back--)
    out.push({
      date: date(back), wearMinutes: 1300, steps: 3400 + (back % 5) * 60, activeMinutes: 38 + (back % 3), sleepMinutes: 420 + (back % 4) * 10,
      restingHeartRate: 64 + (back % 3), hrvRmssd: 30 + (back % 4), skinTempDeviationC: ((back % 5) - 2) / 10, vitalityScore: 82 + (back % 3), ...over(back),
    });
  return out;
}
const run = (h: DailySummary[], consented = ALL, today = TODAY) => priorityFor({ day: h[h.length - 1] ?? null, history: h, consented, today });

test("steady person → scored, total 0, '평소와 비슷합니다'", () => {
  const p = run(history());
  assert.equal(p.status, "scored");
  assert.equal(p.total, 0);
  assert.deepEqual(p.reasons, ["평소와 비슷합니다."]);
  assert.ok(p.baselineDays >= PRIORITY_RULES.baselineMinDays);
});

test("baseline skips the last 2 days: a 2-day change is compared with the usual before it, and counted as a streak", () => {
  const p = run(history(16, (b) => (b <= 2 ? { restingHeartRate: 76 } : {})));
  const hr = p.items.find((i) => i.metric === "restingHeartRate")!;
  assert.equal(hr.usual, 65);                       // not pulled up by the two changed days
  assert.equal(hr.streakDays, 2);
  assert.equal(hr.points, 3);                        // ≥3 spreads (2) + streak (1)
  assert.match(hr.text, /안정 시 심박 분당 76회, 평소 분당 65회보다 \+11회 \(2일째\)/);
});

test("one-day blip scores less than the same change lasting days", () => {
  const blip = run(history(16, (b) => (b === 1 ? { steps: 900 } : {})));
  const lasting = run(history(16, (b) => (b <= 3 ? { steps: 900 } : {})));
  assert.ok(lasting.total > blip.total, `${lasting.total} > ${blip.total}`);
});

test("spread floor: a very steady person's tiny change is not a large deviation", () => {
  const flat = history(16, () => ({ restingHeartRate: 60 }));
  flat[flat.length - 1].restingHeartRate = 62;
  assert.equal(run(flat).items.find((i) => i.metric === "restingHeartRate")!.points, 0);
});

test("sleep counts in both directions; steps only when lower", () => {
  assert.ok(run(history(16, (b) => (b === 1 ? { sleepMinutes: 600 } : {}))).items.find((i) => i.metric === "sleepMinutes")!.points > 0);
  assert.ok(run(history(16, (b) => (b === 1 ? { sleepMinutes: 250 } : {}))).items.find((i) => i.metric === "sleepMinutes")!.points > 0);
  assert.equal(run(history(16, (b) => (b === 1 ? { steps: 9000 } : {}))).items.find((i) => i.metric === "steps")!.points, 0);
});

test("named patterns: 몸 상태 변화 and 활동 위축 add a bonus and lead the reasons", () => {
  const p = run(history(16, (b) => (b <= 2 ? { restingHeartRate: 76, hrvRmssd: 18, steps: 1200, activeMinutes: 10 } : {})));
  assert.deepEqual(p.patterns.map((x) => x.key), ["body_change", "activity_withdrawal"]);
  assert.match(p.reasons[0], /^몸 상태 변화: /);
  assert.match(p.reasons[1], /^활동 위축: /);
  const itemPoints = p.items.reduce((s, i) => s + i.points, 0);
  assert.equal(p.total, itemPoints + 2);
});

test("vitality (device composite) is not added on top of the metrics it summarises", () => {
  const alone = run(history(16, (b) => (b === 1 ? { vitalityScore: 60 } : {})));
  assert.ok(alone.items.find((i) => i.metric === "vitalityScore")!.points > 0);
  const withOthers = run(history(16, (b) => (b === 1 ? { vitalityScore: 60, restingHeartRate: 78 } : {})));
  const v = withOthers.items.find((i) => i.metric === "vitalityScore")!;
  assert.equal(v.points, 0);
  assert.match(v.text, /겹쳐 점수에서 제외/);
});

test("skin temperature is already relative to usual: scored directly, no baseline subtraction", () => {
  const p = run(history(16, (b) => (b === 1 ? { skinTempDeviationC: 1.6 } : {})));
  const t = p.items.find((i) => i.metric === "skinTempDeviationC")!;
  assert.equal(t.points, 2);
  assert.match(t.text, /체온 아님/);
});

test("absolute safety lines count even without a baseline", () => {
  const short = history(3, (b) => (b === 1 ? { restingHeartRate: 104 } : {}));
  const p = run(short);
  assert.equal(p.status, "insufficient_baseline");
  assert.equal(p.total, PRIORITY_RULES.safetyPoints);
  assert.match(p.reasons[0], /분당 100회 이상/);
  const spo2 = run(history(16, (b) => (b === 1 ? { spo2Min: 87 } : {})));
  assert.ok(spo2.items.some((i) => i.kind === "safety" && i.metric === "spo2Min"));
});

test("not enough worn days → insufficient_baseline, nothing compared, not '정상'", () => {
  const p = run(history(5));
  assert.equal(p.status, "insufficient_baseline");
  assert.equal(p.total, 0);
  assert.match(p.reasons[0], /기준을 만들 착용일이 부족/);
  // poorly worn days do not form a baseline either
  assert.equal(run(history(16, (b) => (b > 2 ? { wearMinutes: 300 } : {}))).status, "insufficient_baseline");
});

test("missing / short / stale data stay separate states with total 0 (never a health score)", () => {
  assert.equal(priorityFor({ day: null, history: [], consented: ALL, today: TODAY }).status, "no_data");
  const low = history();
  low[low.length - 1].wearMinutes = 200;
  const pl = run(low);
  assert.deepEqual([pl.status, pl.total], ["low_wear", 0]);
  const stale = run(history(), ALL, "2026-12-20");
  assert.deepEqual([stale.status, stale.total], ["no_data", 0]);
  assert.match(stale.reasons[0], /마지막 2026-12-10/);
});

test("only consented metrics are used; the rest are listed as not consented", () => {
  const p = run(history(16, (b) => (b <= 2 ? { restingHeartRate: 80, steps: 900 } : {})), ["wear", "activity"]);
  assert.ok(p.items.every((i) => ["steps", "activeMinutes"].includes(i.metric)), JSON.stringify(p.items.map((i) => i.metric)));
  assert.ok(p.notConsented.includes("안정 시 심박") && p.notConsented.includes("피부 온도 변화"));
  assert.ok(!p.reasons.join().includes("심박"));
});

test("ranking: total, then highest item, then streak; top N with a positive total are marked", () => {
  const mk = (total: number, pts: number[], status: PriorityResult["status"] = "scored"): PriorityResult => ({
    version: "t", status, date: TODAY, baselineDays: 10, total, patterns: [], reasons: [], notConsented: [],
    items: pts.map((p, i) => ({ metric: `m${i}`, label: "", value: 0, usual: 0, deviation: 0, score: 0, points: p, streakDays: 1, kind: "baseline", text: "" })),
  });
  const list = [mk(0, [0]), mk(4, [1, 1, 1, 1]), mk(4, [3, 1]), mk(0, [], "no_data"), mk(7, [3, 3, 1]), mk(1, [1]), mk(2, [2])];
  const sorted = [...list].sort(comparePriority);
  assert.deepEqual(sorted.map((p) => p.total), [7, 4, 4, 2, 1, 0, 0]);
  assert.deepEqual(sorted[1].items.map((i) => i.points), [3, 1]);
  assert.equal(sorted[6].status, "no_data");
  assert.deepEqual(todayCheckFlags(sorted, 3), [true, true, true, false, false, false, false]);
  assert.deepEqual(todayCheckFlags([mk(0, [0])], 3), [false]);
});

test("no diagnostic or stigmatising wording in any generated reason", () => {
  const cases = [
    history(16, (b) => (b <= 2 ? { restingHeartRate: 76, hrvRmssd: 18, steps: 1200, activeMinutes: 10, skinTempDeviationC: 1.6, vitalityScore: 60, sleepMinutes: 600 } : {})),
    history(16, (b) => (b === 1 ? { spo2Min: 85, restingHeartRate: 110 } : {})),
    history(3), history(),
  ];
  for (const h of cases) {
    const p = run(h);
    for (const t of [...p.reasons, ...p.items.map((i) => i.text)])
      assert.ok(!FORBIDDEN_PATTERNS.some((re) => re.test(t)), t);
  }
});
