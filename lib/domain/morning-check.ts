/**
 * 아침 안부 요약 (AI draft kind `morning_check`) — pure fact building and rule draft.
 *
 * Input: one recipient's latest daily wearable summary, their own baseline (14-day median), open "확인 필요" signals
 * and the metrics they consented to. Output: facts (numbers only, written so a model can quote them as-is) and a
 * rule draft that cites them. Not a medical reading: the draft compares with the person's usual pattern and says
 * what to check today; it never interprets health. See docs/MORNING_CHECK_AI.md.
 */
import type { DraftContent } from "./ai-draft";
import { SIGNAL_LABEL, SIGNAL_RULES, type Baseline, type DailySummary, type SignalType, type WearableMetric } from "./wearable";

export const MORNING_SECTIONS = ["어제 요약", "평소와 다른 점", "오늘 확인할 일"] as const;

export type MorningInput = {
  /** null: active wearable consent missing (withdrawn or never recorded) → no wearable numbers at all */
  consentMetrics: readonly WearableMetric[] | null;
  day: (DailySummary & { id: string }) | null;
  baseline: Baseline | null;
  signals: { id: string; type: SignalType; date: string }[];
  /** device id + last time a daily summary arrived (for the "no recent data" fact) */
  device: { id: string; lastDailyAt: string | null } | null;
  /** today in KST, YYYY-MM-DD */
  today: string;
};

type Add = (text: string, sourceType: string, sourceId: string, field: string) => string;

/** "310분(5시간 10분)" — both forms are in the fact so a model may quote either. */
const minutes = (m: number) => `${m}분(${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ""})`;
const diff = (a: number, b: number) => (a - b > 0 ? `+${a - b}` : String(a - b));
/** "활력 지수는 72점으로 평소 84점보다 12점 낮았습니다." — every number is in the fact it cites. */
/** 로/으로 by the last syllable's final consonant (ㄹ takes 로). */
const ro = (word: string) => {
  const c = word.charCodeAt(word.length - 1) - 0xac00;
  const jong = c >= 0 && c < 11172 ? c % 28 : 0;
  return jong === 0 || jong === 8 ? "로" : "으로";
};
const cmp = (label: string, a: number, b: number, unit: string, [less, more]: [string, string]) =>
  a === b ? `${label} ${a}${unit}${ro(unit)} 평소와 같았습니다.` : `${label} ${a}${unit}${ro(unit)} 평소 ${b}${unit}보다 ${Math.abs(a - b)}${unit} ${a < b ? less : more}습니다.`;
const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);

/** What to check today per signal. Wording is guidance for a phone/visit check — never a health judgment. */
const SIGNAL_ACTION: Record<SignalType, string> = {
  fall_reported: "기기에 낙상 감지 기록이 있습니다. 바로 연락해 상태를 확인하고, 응답이 없으면 119·응급안전안심서비스 절차를 따르세요.",
  sos_reported: "기기에 SOS 버튼 기록이 있습니다. 바로 연락해 상태를 확인하고, 응답이 없으면 119·응급안전안심서비스 절차를 따르세요.",
  spo2_low_reported: "기기에 낮은 산소포화도 기록이 있습니다. 전화로 몸 상태를 여쭙고 필요하면 보건소·의료기관 연계를 검토하세요.",
  no_data: "요약이 들어오지 않았습니다. 방문·전화 때 반지 착용과 충전, 휴대폰 동기화 상태를 확인하세요.",
  low_wear: "착용 시간이 짧았습니다. 반지 착용과 충전 상태를 확인하세요.",
  activity_drop: "활동량이 평소보다 줄었습니다. 안부 전화로 외출·식사 여부를 여쭤보세요.",
  sleep_change: "수면 시간이 평소와 달랐습니다. 안부 전화로 잠자리와 컨디션을 여쭤보세요.",
  resting_hr_change: "안정 시 심박이 평소와 달랐습니다. 안부 전화로 컨디션을 여쭤보세요.",
  vitality_drop: "활력 지수가 평소보다 낮았습니다. 안부 전화로 식사·수면·기분을 여쭤보세요.",
  hrv_drop: "심박변이도가 평소보다 낮았습니다. 안부 전화로 피로감과 수면을 여쭤보세요.",
  skin_temp_rise: "피부 온도가 평소보다 높게 기록되었습니다. 체온이 아니므로 전화로 몸 상태를 확인하세요.",
};

export function buildMorningCheck(input: MorningInput, add: Add): DraftContent {
  const s1: DraftContent["sections"][number]["sentences"] = [];
  const s2: typeof s1 = [];
  const s3: typeof s1 = [];
  const S = (arr: typeof s1, text: string, ...ids: (string | null)[]) => {
    const factIds = ids.filter((x): x is string => Boolean(x));
    if (factIds.length) arr.push({ text, factIds });
  };

  if (!input.consentMetrics) {
    const f = add("웨어러블 동의 상태: 활성 동의 없음", "wearable_consent", input.device?.id ?? "none", "status");
    S(s1, "활성 상태의 웨어러블 동의가 없어 측정값을 요약하지 않습니다.", f);
    S(s3, "측정값이 필요하면 대상자 동의 절차를 다시 진행하세요.", f);
    return sections(s1, s2, s3);
  }
  const ok = (m: WearableMetric) => input.consentMetrics!.includes(m);
  const d = input.day;
  const b = input.baseline && input.baseline.days >= SIGNAL_RULES.baselineMinDays ? input.baseline : null;

  if (!d) {
    const f = add(`최근 일 요약 수신: ${input.device?.lastDailyAt?.slice(0, 10) ?? "없음"}`, "wearable_device", input.device?.id ?? "none", "last_daily_at");
    S(s1, "최근 받은 일 요약이 없습니다.", f);
    S(s3, "방문·전화 때 반지 착용과 충전, 휴대폰 동기화 상태를 확인하세요.", f);
    return sections(s1, s2, s3);
  }
  const src = d.id;
  const date = add(`요약일: ${d.date}`, "wearable_daily_summary", src, "summary_date");
  const late = dayDiff(input.today, d.date);
  // rule sentences only use numbers that appear in the cited fact (same standard the AI sentences are held to)
  if (late >= 2) S(s1, `가장 최근 요약은 ${d.date} 자료로, 어제 자료가 아직 들어오지 않았습니다.`, date);

  // 어제 요약 — one fact per consented metric
  const facts: Partial<Record<string, string>> = {};
  if (ok("wear")) {
    facts.wear = add(`착용 시간: ${minutes(d.wearMinutes)}`, "wearable_daily_summary", src, "wear_minutes");
    S(s1, `반지를 ${Math.floor(d.wearMinutes / 60)}시간${d.wearMinutes % 60 ? ` ${d.wearMinutes % 60}분` : ""} 착용했습니다.`, facts.wear);
  }
  if (ok("vitality") && d.vitalityScore != null) {
    const t = b?.vitalityScore != null ? `활력 지수: ${d.vitalityScore}점, 평소 ${b.vitalityScore}점, 차이 ${diff(d.vitalityScore, b.vitalityScore)}점` : `활력 지수: ${d.vitalityScore}점 (평소 기준 없음)`;
    facts.vitality = add(t, "wearable_daily_summary", src, "vitality_score");
    S(s1, b?.vitalityScore != null ? cmp("활력 지수는", d.vitalityScore, b.vitalityScore, "점", ["낮았", "높았"]) : `활력 지수는 ${d.vitalityScore}점입니다(비교할 평소 기준이 아직 없습니다).`, facts.vitality);
  }
  if (ok("sleep") && d.sleepMinutes != null) {
    const t = b?.sleepMinutes != null ? `수면 시간: ${minutes(d.sleepMinutes)}, 평소 ${minutes(b.sleepMinutes)}, 차이 ${diff(d.sleepMinutes, b.sleepMinutes)}분` : `수면 시간: ${minutes(d.sleepMinutes)} (평소 기준 없음)`;
    facts.sleep = add(t, "wearable_daily_summary", src, "sleep_minutes");
    S(s1, b?.sleepMinutes != null ? cmp("수면 시간은", d.sleepMinutes, b.sleepMinutes, "분", ["짧았", "길었"]) : `수면 시간은 ${d.sleepMinutes}분입니다.`, facts.sleep);
  }
  if (ok("activity") && d.steps != null) {
    const t = b?.steps != null ? `걸음 수: ${d.steps}보, 평소 ${b.steps}보, 차이 ${diff(d.steps, b.steps)}보` : `걸음 수: ${d.steps}보 (평소 기준 없음)`;
    facts.steps = add(t, "wearable_daily_summary", src, "steps");
    S(s1, b?.steps != null ? cmp("걸음 수는", d.steps, b.steps, "보", ["적었", "많았"]) : `걸음 수는 ${d.steps}보입니다.`, facts.steps);
  }
  if (ok("heart_rate") && d.restingHeartRate != null) {
    const t = b?.restingHeartRate != null ? `안정 시 심박: 분당 ${d.restingHeartRate}회, 평소 분당 ${b.restingHeartRate}회, 차이 ${diff(d.restingHeartRate, b.restingHeartRate)}회` : `안정 시 심박: 분당 ${d.restingHeartRate}회 (평소 기준 없음)`;
    facts.rhr = add(t, "wearable_daily_summary", src, "resting_heart_rate");
    S(s1, `안정 시 심박은 분당 ${d.restingHeartRate}회입니다.`, facts.rhr);
  }
  if (ok("hrv") && d.hrvRmssd != null) {
    const t = b?.hrvRmssd != null ? `심박변이도: ${d.hrvRmssd}밀리초, 평소 ${b.hrvRmssd}밀리초, 차이 ${diff(d.hrvRmssd, b.hrvRmssd)}밀리초` : `심박변이도: ${d.hrvRmssd}밀리초 (평소 기준 없음)`;
    facts.hrv = add(t, "wearable_daily_summary", src, "hrv_rmssd");
    S(s1, b?.hrvRmssd != null ? cmp("심박변이도는", d.hrvRmssd, b.hrvRmssd, "밀리초", ["낮았", "높았"]) : `심박변이도는 ${d.hrvRmssd}밀리초입니다.`, facts.hrv);
  }
  if (ok("skin_temp") && d.skinTempDeviationC != null) {
    const v = d.skinTempDeviationC;
    facts.skin = add(`피부 온도 변화: 평소 대비 ${v > 0 ? "+" : ""}${v.toFixed(1)}℃ (체온 아님)`, "wearable_daily_summary", src, "skin_temp_dev_c");
    S(s1, `피부 온도는 평소 대비 ${v > 0 ? "+" : ""}${v.toFixed(1)}℃로 기록되었습니다(체온이 아닙니다).`, facts.skin);
  }
  if (!b) S(s1, "착용 기록이 충분히 쌓이지 않아 평소와의 비교는 제한적입니다.", date);

  // 평소와 다른 점 + 오늘 확인할 일 — from open signals (the rules already decided "different"; the draft only explains)
  const seen = new Set<SignalType>();
  for (const sg of input.signals) {
    if (seen.has(sg.type)) continue;
    seen.add(sg.type);
    const f = add(`확인 필요 신호: ${SIGNAL_LABEL[sg.type]} (${sg.date})`, "wearable_signal", sg.id, "signal_type");
    const metricFact = { activity_drop: facts.steps, sleep_change: facts.sleep, resting_hr_change: facts.rhr, vitality_drop: facts.vitality, hrv_drop: facts.hrv, skin_temp_rise: facts.skin, low_wear: facts.wear }[sg.type as string] ?? null;
    S(s2, `${SIGNAL_LABEL[sg.type]} 신호가 열려 있습니다.`, f, metricFact);
    S(s3, SIGNAL_ACTION[sg.type], f, metricFact);
  }
  if (!input.signals.length) {
    const all = [date, ...Object.values(facts)].filter((x): x is string => Boolean(x));
    S(s2, "열린 확인 필요 신호가 없습니다.", ...all);
    S(s3, "평소처럼 정기 안부 확인을 이어가면 됩니다.", date);
  }
  if (late >= 2 && !seen.has("no_data")) S(s3, "최근 요약이 늦게 들어오고 있습니다. 반지 충전과 휴대폰 동기화 상태를 확인하세요.", date);
  return sections(s1, s2, s3);
}

function sections(...xs: DraftContent["sections"][number]["sentences"][]): DraftContent {
  return { sections: MORNING_SECTIONS.map((title, i) => ({ title, sentences: xs[i] })) };
}
