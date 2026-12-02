import assert from "node:assert/strict";
import { test } from "node:test";
import { FORBIDDEN_PATTERNS, verifyDraft, type Fact } from "../../lib/domain/ai-draft";
import { buildMorningCheck, MORNING_SECTIONS, type MorningInput } from "../../lib/domain/morning-check";
import type { WearableMetric } from "../../lib/domain/wearable";
import { selectSendableFacts } from "../../lib/server/ai/fact-policy";
import { buildMessages } from "../../lib/server/ai/local-llm";
import { sentenceEvidenceProblems } from "../../lib/server/ai/provider";

const ALL: WearableMetric[] = ["wear", "activity", "sleep", "heart_rate", "hrv", "skin_temp", "vitality"];
const base = { days: 14, steps: 3400, sleepMinutes: 420, restingHeartRate: 64, vitalityScore: 82, hrvRmssd: 31 };
const day = { id: "wds_1", date: "2026-12-01", wearMinutes: 1330, steps: 1700, sleepMinutes: 310, restingHeartRate: 74, hrvRmssd: 17, skinTempDeviationC: 1.3, vitalityScore: 66 };

function build(over: Partial<MorningInput> = {}) {
  const facts: Fact[] = [];
  const add = (text: string, sourceType: string, sourceId: string, field: string) => {
    const id = `F${facts.length + 1}`;
    facts.push({ id, text, sourceType, sourceId, field });
    return id;
  };
  const content = buildMorningCheck({
    consentMetrics: ALL, day, baseline: base, device: { id: "wdv_1", lastDailyAt: "2026-12-01" }, today: "2026-12-02",
    signals: [{ id: "wsg_1", type: "vitality_drop", date: "2026-12-01" }, { id: "wsg_2", type: "skin_temp_rise", date: "2026-12-01" }],
    ...over,
  }, add);
  return { content, facts };
}

test("morning check: three fixed sections, every sentence cites facts and passes the same evidence checks as AI sentences", () => {
  const { content, facts } = build();
  assert.deepEqual(content.sections.map((s) => s.title), [...MORNING_SECTIONS]);
  assert.ok(verifyDraft(content, facts).ok);
  const byId = new Map(facts.map((f) => [f.id, f]));
  for (const s of content.sections)
    for (const sen of s.sentences) assert.deepEqual(sentenceEvidenceProblems(sen.text, sen.factIds.map((id) => byId.get(id)!)), [], sen.text);
  const text = content.sections.flatMap((s) => s.sentences.map((x) => x.text)).join("\n");
  assert.match(text, /활력 지수는 66점으로 평소 82점보다 16점 낮았습니다/);
  assert.match(text, /수면 시간은 310분으로 평소 420분보다 110분 짧았습니다/);
  assert.match(text, /체온이 아닙니다/);
  assert.match(text, /활력 지수 하락 신호가 열려 있습니다/);
  // the difference a model may quote is written into the fact
  assert.ok(facts.some((f) => f.text === "활력 지수: 66점, 평소 82점, 차이 -16점"));
  assert.ok(facts.some((f) => f.text.startsWith("수면 시간: 310분(5시간 10분), 평소 420분(7시간), 차이 -110분")));
});

test("morning check: only consented metrics become facts; no active consent → no numbers at all", () => {
  const limited = build({ consentMetrics: ["wear", "sleep"] });
  const fields = limited.facts.map((f) => f.field);
  assert.ok(fields.includes("sleep_minutes") && fields.includes("wear_minutes"));
  for (const f of ["vitality_score", "steps", "hrv_rmssd", "skin_temp_dev_c", "resting_heart_rate"]) assert.ok(!fields.includes(f), f);

  const none = build({ consentMetrics: null });
  assert.equal(none.facts.length, 1);
  assert.equal(none.facts[0].sourceType, "wearable_consent");
  assert.ok(!/\d/.test(none.facts[0].text));
});

test("morning check: no signals → '평소와 비슷'; no data → charging/sync check; stale day → late notice", () => {
  const calm = build({ signals: [] });
  assert.match(calm.content.sections[1].sentences[0].text, /열린 확인 필요 신호가 없습니다/);
  const nodata = build({ day: null, signals: [] });
  assert.match(nodata.content.sections[2].sentences[0].text, /충전/);
  const late = build({ today: "2026-12-05", signals: [] });
  assert.ok(late.content.sections[0].sentences.some((s) => /어제 자료가 아직 들어오지 않았습니다/.test(s.text)));
  const noBase = build({ baseline: { ...base, days: 2 }, signals: [] });
  assert.ok(noBase.facts.some((f) => f.text === "활력 지수: 66점 (평소 기준 없음)"));
});

test("morning check facts are all sendable to the local model (system values, no identifiers)", () => {
  const { facts } = build();
  const { sendable, excluded } = selectSendableFacts(facts);
  assert.equal(excluded.length, 0, JSON.stringify(excluded));
  assert.equal(sendable.length, facts.length);
});

test("health-interpretation phrases are refused in every draft kind", () => {
  for (const t of ["발열이 의심됩니다.", "감염 가능성이 있습니다.", "질환이 의심됩니다.", "건강이 악화되었습니다.", "이상 소견이 있습니다.", "상태가 나빠졌습니다."])
    assert.ok(FORBIDDEN_PATTERNS.some((p) => p.test(t)), t);
  for (const t of ["피부 온도가 평소보다 높게 기록되었습니다.", "병원이 요청한 지역 서비스가 있습니다.", "안부 전화로 컨디션을 여쭤보세요."])
    assert.ok(!FORBIDDEN_PATTERNS.some((p) => p.test(t)), t);
});

test("local model prompt for morning_check adds the no-interpretation rules; other kinds are unchanged", () => {
  const m = buildMessages("morning_check", [...MORNING_SECTIONS], []);
  assert.match(m[0].content, /질병·발열·감염을 추정하지 않습니다/);
  assert.match(m[1].content, /오늘 확인할 일/);
  assert.doesNotMatch(buildMessages("social_opinion", ["a"], [])[0].content, /발열/);
});

test("evidence checks: index names must match the facts; '평소' needs a usual value in the cited fact", () => {
  const f = (text: string): Fact => ({ id: "F1", text, sourceType: "wearable_daily_summary", sourceId: "s", field: "x" });
  assert.deepEqual(sentenceEvidenceProblems("활력 지수는 66점입니다.", [f("활력 지수: 66점, 평소 82점, 차이 -16점")]), []);
  assert.match(sentenceEvidenceProblems("화력 지수는 66점입니다.", [f("활력 지수: 66점, 평소 82점, 차이 -16점")]).join(), /지표 이름/);
  assert.deepEqual(sentenceEvidenceProblems("안정 시 심박은 평소 분당 65회보다 9회 많았습니다.", [f("안정 시 심박: 분당 74회, 평소 분당 65회, 차이 +9회")]), []);
  assert.match(sentenceEvidenceProblems("착용 시간이 평소보다 길었습니다.", [f("착용 시간: 1351분(22시간 31분)")]).join(), /평소 비교/);
  assert.match(sentenceEvidenceProblems("활력 지수가 평소보다 낮았습니다.", [f("활력 지수: 66점 (평소 기준 없음)")]).join(), /평소 비교/);
});
