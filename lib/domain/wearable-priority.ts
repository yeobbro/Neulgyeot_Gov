/**
 * 확인 우선순위 (단계 1) — 일 요약 기기 착용자를 "누구부터 확인할지" 정렬하는 설명 가능한 점수표.
 *
 * 질병·입원·응급 확률이 아니다. 본인 평소와 얼마나, 며칠째, 몇 가지가 함께 다른지를 NEWS2 방식의 0~3점 표로 더한다.
 * 모든 점수는 근거 문장과 함께 나간다. 임계값은 현장·의료진 검토 전 임시값이다 (docs/WEARABLE_PRIORITY.md).
 *
 * 설계 원칙 (공개 데이터 실험 근거, docs/WEARABLE_PRIORITY.md §2)
 *  - 개인 기준선은 절대값을 보완한다: 절대 안전선(L5)은 기준선과 무관하게 점수가 된다.
 *  - '벗어난 항목 수' 하나만으로 점수를 만들지 않는다: 항목 점수 + 지속 + 이름 붙인 패턴으로만 더한다.
 *  - 미착용·미수신은 건강 점수에 섞지 않는다: 별도 상태(low_wear / no_data)로 두고 기존 신호가 업무를 만든다.
 *  - 등록 후 경과일·수신 일수 같은 시점 특징은 쓰지 않는다.
 */
import type { DailySummary, WearableMetric } from "./wearable";

export const PRIORITY_VERSION = "p1-2026-12";

/** All thresholds in one place (tenant-configurable after the pilot). */
export const PRIORITY_RULES = {
  /** baseline = days [gap+1, gap+window] before the day: recent change must not leak into "usual" */
  baselineWindowDays: 14,
  baselineGapDays: 2,
  baselineMinDays: 7,
  /** a day counts (for the baseline and for comparison) only when worn this long */
  minWearMinutes: 600,
  /** |deviation| / spread bands → points */
  band2: 2,
  band3: 3,
  streakMinDays: 2,
  streakLookbackDays: 7,
  patternBonus: 1,
  safetyPoints: 3,
  spo2SafetyBelow: 90,
  restingHrSafetyAtLeast: 100,
  /** device already reports skin temperature relative to the person's usual (℃) */
  skinTemp1: 1.0,
  skinTemp2: 1.5,
  hrvMinBaselineMs: 15,
  /** more than this many days since the latest summary → no comparison ("최근 요약 없음") */
  staleDays: 2,
  /** at most this many people per list are marked "오늘 먼저 확인" */
  dailyTopN: 3,
} as const;
export type PriorityRules = typeof PRIORITY_RULES;

type Direction = "down" | "up" | "both";
type NumericField = "steps" | "activeMinutes" | "sleepMinutes" | "restingHeartRate" | "hrvRmssd" | "vitalityScore";
type Spec = { field: NumericField; consent: WearableMetric; label: string; dir: Direction; floor: number; unit: (v: number) => string; diff: (d: number) => string; composite?: true };

const hm = (min: number) => `${Math.floor(min / 60)}시간${min % 60 ? ` ${min % 60}분` : ""}`;
const signed = (n: number, unit = "") => `${n > 0 ? "+" : ""}${n.toLocaleString("ko-KR")}${unit}`;

/** Comparison metrics. `floor` keeps a very steady person's tiny change from looking large. */
export const PRIORITY_METRICS: readonly Spec[] = [
  { field: "steps", consent: "activity", label: "걸음 수", dir: "down", floor: 300, unit: (v) => `${v.toLocaleString("ko-KR")}보`, diff: (d) => signed(d, "보") },
  { field: "activeMinutes", consent: "activity", label: "활동 시간", dir: "down", floor: 10, unit: (v) => `${v}분`, diff: (d) => signed(d, "분") },
  { field: "sleepMinutes", consent: "sleep", label: "수면 시간", dir: "both", floor: 30, unit: hm, diff: (d) => signed(d, "분") },
  { field: "restingHeartRate", consent: "heart_rate", label: "안정 시 심박", dir: "up", floor: 3, unit: (v) => `분당 ${v}회`, diff: (d) => signed(d, "회") },
  { field: "hrvRmssd", consent: "hrv", label: "심박변이도(HRV)", dir: "down", floor: 3, unit: (v) => `${v}ms`, diff: (d) => signed(d, "ms") },
  // Device-computed composite of the other metrics: counted only when nothing else scored (no double counting).
  { field: "vitalityScore", consent: "vitality", label: "활력 지수", dir: "down", floor: 3, unit: (v) => `${v}점`, diff: (d) => signed(d, "점"), composite: true },
];

export type PriorityStatus = "scored" | "insufficient_baseline" | "low_wear" | "no_data";
export const PRIORITY_STATUS_LABEL: Record<PriorityStatus, string> = {
  scored: "평소 대비 비교",
  insufficient_baseline: "기준선 부족 (비교 안 함)",
  low_wear: "착용 부족 (비교 안 함)",
  no_data: "최근 요약 없음",
};

export type PriorityItem = {
  metric: string; label: string; value: number; usual: number | null; deviation: number | null;
  /** how many usual-spreads away, in the worrying direction (positive = worrying) */
  score: number | null; points: number; streakDays: number; kind: "baseline" | "device_relative" | "safety"; text: string;
};
export type PriorityPattern = { key: "body_change" | "activity_withdrawal"; label: string; text: string };
export type PriorityResult = {
  version: string; status: PriorityStatus; date: string | null; baselineDays: number; total: number;
  items: PriorityItem[]; patterns: PriorityPattern[]; reasons: string[]; notConsented: string[];
};

export const PATTERN_LABEL: Record<PriorityPattern["key"], string> = { body_change: "몸 상태 변화", activity_withdrawal: "활동 위축" };

const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);
function quantile(sorted: number[], q: number) {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  return sorted[lo] + (sorted[Math.min(lo + 1, sorted.length - 1)] - sorted[lo]) * (pos - lo);
}
const round1 = (n: number) => Math.round(n * 10) / 10;

type Stat = { usual: number; spread: number; days: number };
function baselineStats(history: DailySummary[], date: string, field: NumericField, floor: number, r: PriorityRules): Stat | null {
  const xs = history
    .filter((h) => { const d = dayDiff(date, h.date); return d > r.baselineGapDays && d <= r.baselineGapDays + r.baselineWindowDays && h.wearMinutes >= r.minWearMinutes; })
    .map((h) => h[field]).filter((v): v is number => typeof v === "number").sort((a, b) => a - b);
  if (xs.length < r.baselineMinDays) return null;
  const usual = quantile(xs, 0.5);
  return { usual: Math.round(usual * 10) / 10, spread: Math.max(quantile(xs, 0.75) - quantile(xs, 0.25), floor), days: xs.length };
}
const worrying = (dir: Direction, z: number) => (dir === "down" ? -z : dir === "up" ? z : Math.abs(z));
const bandPoints = (s: number, r: PriorityRules) => (s >= r.band3 ? 2 : s >= r.band2 ? 1 : 0);

/** Worrying score of one metric on one day, or null when it cannot be compared. */
function metricScore(day: DailySummary | undefined, history: DailySummary[], spec: Spec, r: PriorityRules) {
  if (!day || day.wearMinutes < r.minWearMinutes) return null;
  const v = day[spec.field];
  if (typeof v !== "number") return null;
  const st = baselineStats(history, day.date, spec.field, spec.floor, r);
  if (!st) return null;
  if (spec.field === "hrvRmssd" && st.usual < r.hrvMinBaselineMs) return null;
  return { value: v, stat: st, score: worrying(spec.dir, (v - st.usual) / st.spread) };
}

/** Consecutive days ending at `date` on which `check` held (`date` itself included). */
function streak(byDate: Map<string, DailySummary>, date: string, r: PriorityRules, check: (d: DailySummary | undefined) => boolean) {
  let n = 0;
  for (let i = 0; i < r.streakLookbackDays; i++) {
    const d = new Date(Date.parse(`${date}T00:00:00Z`) - i * 86_400_000).toISOString().slice(0, 10);
    if (!check(byDate.get(d))) break;
    n++;
  }
  return n;
}

export type PriorityInput = {
  /** the day to judge (normally the latest summary); null when nothing has arrived */
  day: DailySummary | null;
  /** earlier days (may include `day`); only days before it form the baseline */
  history: DailySummary[];
  /** consent categories currently granted; metrics outside them are never used */
  consented: readonly string[];
  /** today (KST, YYYY-MM-DD) */
  today: string;
};

export function priorityFor(input: PriorityInput, r: PriorityRules = PRIORITY_RULES): PriorityResult {
  const { day, history, consented, today } = input;
  const granted = (m: WearableMetric) => consented.includes(m);
  const notConsented = [...new Set(PRIORITY_METRICS.filter((s) => !granted(s.consent)).map((s) => s.label))];
  if (!granted("skin_temp")) notConsented.push("피부 온도 변화");
  const empty = (status: PriorityStatus, reason: string, baselineDays = 0): PriorityResult =>
    ({ version: PRIORITY_VERSION, status, date: day?.date ?? null, baselineDays, total: 0, items: [], patterns: [], reasons: [reason], notConsented });

  if (!day) return empty("no_data", "요약이 아직 수신되지 않았습니다. 착용·충전·동기화 상태를 확인하세요.");
  if (dayDiff(today, day.date) > r.staleDays)
    return empty("no_data", `최근 요약이 없습니다(마지막 ${day.date}). 착용·충전·동기화 상태를 확인하세요.`);

  const items: PriorityItem[] = [];
  // L5 absolute safety lines: independent of the baseline and of wear time.
  if (granted("spo2") && typeof day.spo2Min === "number" && day.spo2Min < r.spo2SafetyBelow)
    items.push({ metric: "spo2Min", label: "최저 산소포화도", value: day.spo2Min, usual: null, deviation: null, score: null, points: r.safetyPoints, streakDays: 1, kind: "safety",
      text: `기기 측정 최저 산소포화도 ${day.spo2Min}% (기준 ${r.spo2SafetyBelow}% 미만, 측정 오류일 수 있음)` });
  const hrSafety = granted("heart_rate") && typeof day.restingHeartRate === "number" && day.restingHeartRate >= r.restingHrSafetyAtLeast;

  const byDate = new Map(history.map((h) => [h.date, h]));
  byDate.set(day.date, day);
  const all = [...byDate.values()];

  if (day.wearMinutes < r.minWearMinutes) {
    if (hrSafety) items.push(safetyHr(day.restingHeartRate!, r));
    return finish({ ...empty("low_wear", `착용 ${hm(day.wearMinutes)} — 하루 ${hm(r.minWearMinutes)} 미만이라 평소와 비교하지 않습니다.`), items }, r);
  }

  const scores = new Map<NumericField, ReturnType<typeof metricScore>>();
  let baselineDays = 0;
  for (const spec of PRIORITY_METRICS) {
    if (!granted(spec.consent)) continue;
    const m = metricScore(day, all, spec, r);
    scores.set(spec.field, m);
    if (m) baselineDays = Math.max(baselineDays, m.stat.days);
    if (!m) continue;
    const pts = bandPoints(m.score, r);
    const days = pts > 0 ? streak(byDate, day.date, r, (d) => { const x = metricScore(d, all, spec, r); return !!x && x.score >= r.band2; }) : 0;
    const dev = round1(m.value - m.stat.usual);
    items.push({
      metric: spec.field, label: spec.label, value: m.value, usual: m.stat.usual, deviation: dev, score: round1(m.score),
      points: pts + (pts > 0 && days >= r.streakMinDays ? 1 : 0), streakDays: days, kind: "baseline",
      text: `${spec.label} ${spec.unit(m.value)}, 평소 ${spec.unit(Math.round(m.stat.usual))}보다 ${spec.diff(Math.round(dev))}${days >= r.streakMinDays ? ` (${days}일째)` : ""}`,
    });
  }

  if (granted("skin_temp") && typeof day.skinTempDeviationC === "number") {
    const t = day.skinTempDeviationC;
    const pts = t >= r.skinTemp2 ? 2 : t >= r.skinTemp1 ? 1 : 0;
    const days = pts > 0 ? streak(byDate, day.date, r, (d) => !!d && typeof d.skinTempDeviationC === "number" && d.skinTempDeviationC >= r.skinTemp1) : 0;
    items.push({ metric: "skinTempDeviationC", label: "피부 온도 변화", value: t, usual: 0, deviation: t, score: null, points: pts + (pts > 0 && days >= r.streakMinDays ? 1 : 0), streakDays: days,
      kind: "device_relative", text: `손가락 피부 온도 평소 대비 ${t > 0 ? "+" : ""}${t.toFixed(1)}℃ (체온 아님${days >= r.streakMinDays ? `, ${days}일째` : ""})` });
  }

  if (hrSafety) {
    const hr = items.find((i) => i.metric === "restingHeartRate");
    if (hr) { hr.points = Math.max(hr.points, r.safetyPoints); hr.kind = "safety"; hr.text += ` · 분당 ${r.restingHrSafetyAtLeast}회 이상`; }
    else items.push(safetyHr(day.restingHeartRate!, r));
  }

  // Composite (vitality) is not added on top of the metrics it is made of.
  const others = items.some((i) => i.points > 0 && i.metric !== "vitalityScore");
  const vit = items.find((i) => i.metric === "vitalityScore");
  if (vit && others && vit.points > 0) { vit.points = 0; vit.text += " (다른 항목과 겹쳐 점수에서 제외)"; }

  // L3 named patterns (wording is descriptive, never a diagnosis).
  const hit = (f: NumericField) => { const m = scores.get(f); return !!m && m.score >= r.band2; };
  const skinUp = granted("skin_temp") && typeof day.skinTempDeviationC === "number" && day.skinTempDeviationC >= r.skinTemp1;
  const patterns: PriorityPattern[] = [];
  if (hit("restingHeartRate") && (hit("hrvRmssd") || skinUp))
    patterns.push({ key: "body_change", label: PATTERN_LABEL.body_change, text: `안정 시 심박이 높고 ${hit("hrvRmssd") ? "심박변이도가 낮습니다" : "피부 온도가 평소보다 높습니다"}. 컨디션을 여쭤보세요.` });
  const sleepLong = (() => { const m = scores.get("sleepMinutes"); return !!m && m.score >= r.band2 && m.value > m.stat.usual; })();
  if (hit("steps") && (sleepLong || hit("activeMinutes")))
    patterns.push({ key: "activity_withdrawal", label: PATTERN_LABEL.activity_withdrawal, text: `걸음 수가 줄고 ${sleepLong ? "수면 시간이 길어졌습니다" : "활동 시간도 줄었습니다"}. 외출·식사·거동을 여쭤보세요.` });

  if (baselineDays === 0 && !items.some((i) => i.points > 0))
    return finish({ ...empty("insufficient_baseline", `평소 기준을 만들 착용일이 부족합니다(유효일 ${r.baselineMinDays}일 필요). 비교하지 않습니다.`), items }, r);

  return finish({ version: PRIORITY_VERSION, status: baselineDays ? "scored" : "insufficient_baseline", date: day.date, baselineDays, total: 0, items, patterns, reasons: [], notConsented }, r);
}

function safetyHr(v: number, r: PriorityRules): PriorityItem {
  return { metric: "restingHeartRate", label: "안정 시 심박", value: v, usual: null, deviation: null, score: null, points: r.safetyPoints, streakDays: 1, kind: "safety",
    text: `안정 시 심박 분당 ${v}회 (분당 ${r.restingHrSafetyAtLeast}회 이상)` };
}

function finish(res: PriorityResult, r: PriorityRules): PriorityResult {
  const items = [...res.items].sort((a, b) => b.points - a.points || b.streakDays - a.streakDays);
  const total = items.reduce((s, i) => s + i.points, 0) + res.patterns.length * r.patternBonus;
  const reasons = res.status === "scored" || items.some((i) => i.points > 0)
    ? [...res.patterns.map((p) => `${p.label}: ${p.text}`), ...items.filter((i) => i.points > 0).map((i) => i.text)]
    : res.reasons;
  return { ...res, items, total, reasons: reasons.length ? reasons : res.status === "scored" ? ["평소와 비슷합니다."] : res.reasons };
}

const STATUS_ORDER: Record<PriorityStatus, number> = { scored: 0, insufficient_baseline: 1, low_wear: 2, no_data: 3 };
const maxPoints = (p: PriorityResult) => Math.max(0, ...p.items.map((i) => i.points));
const maxStreak = (p: PriorityResult) => Math.max(0, ...p.items.filter((i) => i.points > 0).map((i) => i.streakDays));

/** Sort order: total → highest single item → longest streak → can-be-compared first. Stable otherwise. */
export function comparePriority(a: PriorityResult, b: PriorityResult) {
  return b.total - a.total || maxPoints(b) - maxPoints(a) || maxStreak(b) - maxStreak(a) || STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
}

/** The first `n` rows with a positive total are "오늘 먼저 확인". Rows must already be sorted with comparePriority. */
export function todayCheckFlags(sorted: PriorityResult[], n: number = PRIORITY_RULES.dailyTopN): boolean[] {
  let left = n;
  return sorted.map((p) => (p.total > 0 && left-- > 0));
}
