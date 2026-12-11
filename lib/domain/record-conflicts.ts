/**
 * 기록 불일치 후보 (record-conflict candidates) — docs/RECORD_CONFLICTS.md.
 *
 * RULES ONLY. No language model takes part in finding these: each rule compares two specific records and, when they
 * disagree, shows both with their record ids so a staff member can open them and decide which (if either) to correct.
 * A language model asked to "find contradictions" can report ones that are not there; a fixed comparison cannot, though
 * it can still flag two records that legitimately differ — hence "후보" (candidate) and a stated reason they may differ.
 *
 * Read-only: nothing is changed, no task is created, and it is not a clinical or urgency judgement.
 */

export const CONFLICT_RULES = ["device_consent", "worker_inactive", "monitoring_signal", "wear_steps", "summary_after_approval", "dispatch_alert"] as const;
export type ConflictRule = (typeof CONFLICT_RULES)[number];

export const CONFLICT_RULE_LABEL: Record<ConflictRule, string> = {
  device_consent: "웨어러블 동의 ↔ 기기 상태",
  worker_inactive: "주 담당자 지정 ↔ 계정 상태",
  monitoring_signal: "모니터링 기록 ↔ 웨어러블 신호",
  wear_steps: "착용 시간 ↔ 걸음 수",
  summary_after_approval: "승인한 아침 요약 ↔ 이후 수신 데이터",
  dispatch_alert: "출동 완료 ↔ 알림 상태",
};

export const CONFLICT_THRESHOLDS = {
  /** A monitoring record older than this is not compared with wearable signals. */
  monitoringLookbackDays: 7,
  /** A signal counts as "known at check time" if its date is within this many days before the check. */
  signalBeforeCheckDays: 3,
  /** wear_steps: worn less than this … */
  wearMinutesBelow: 60,
  /** … but at least this many steps on the same day. */
  stepsAtLeast: 2000,
} as const;

export type ConflictSide = { label: string; text: string; /** record id / field */ source: string };
export type RecordConflict = {
  id: string; caseId: string; rule: ConflictRule; title: string; a: ConflictSide; b: ConflictSide;
  /** Why the two may legitimately differ. */
  caveat: string;
  /** Where to look. */
  href: string;
};

/** Plain rows for one case, as read by the service. Dates are YYYY-MM-DD (KST); instants are ISO strings. */
export type ConflictInput = {
  caseId: string;
  /** Active devices whose consent is not active. */
  devicesWithoutConsent: { deviceId: string; consentId: string; consentStatus: string; withdrawnAt: string | null }[];
  /** Set when the case's primary worker account is deactivated. */
  inactiveWorker: { userId: string; name: string } | null;
  /** Latest monitoring record, if any. */
  monitoring: { id: string; checkedDate: string; statusChange: string; planChangeNeeded: boolean } | null;
  /** Open (unreviewed) wearable signals. */
  openSignals: { id: string; date: string; message: string }[];
  /** Latest daily summary. */
  latestSummary: { id: string; date: string; wearMinutes: number; steps: number | null; receivedAt: string } | null;
  /** Today's approved morning_check draft, if any. */
  approvedMorning: { draftId: string; approvedAt: string } | null;
  /** Completed dispatches whose linked alert is still not resolved. */
  completedDispatchOpenAlert: { dispatchId: string; closedAt: string; alertId: string; alertStatus: string; alertMessage: string }[];
  /** YYYY-MM-DD (KST). */
  today: string;
};

/** A long list is cut to the latest few; the count stays in the label. */
const SHOWN = 2;
const more = (n: number) => (n > SHOWN ? ` 외 ${n - SHOWN}건` : "");
const dayDiff = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const hm = (isoStr: string) => new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(isoStr));

export function caseConflicts(i: ConflictInput): RecordConflict[] {
  const out: RecordConflict[] = [];
  const add = (rule: ConflictRule, key: string, c: Omit<RecordConflict, "id" | "caseId" | "rule">) => out.push({ id: `${i.caseId}:${rule}:${key}`, caseId: i.caseId, rule, ...c });
  const T = CONFLICT_THRESHOLDS;

  for (const d of i.devicesWithoutConsent)
    add("device_consent", d.deviceId, {
      title: "웨어러블 동의는 철회됐는데 기기가 활성 상태입니다",
      a: { label: "웨어러블 동의", text: `상태 ${d.consentStatus === "withdrawn" ? "철회" : d.consentStatus}${d.withdrawnAt ? ` (${hm(d.withdrawnAt)})` : ""}`, source: d.consentId },
      b: { label: "웨어러블 기기", text: "상태 활성", source: d.deviceId },
      caveat: "새 동의를 받는 중일 수 있습니다. 그렇다면 기기를 새 동의로 다시 등록해야 합니다.",
      href: `/cases/${i.caseId}?tab=wearable`,
    });

  if (i.inactiveWorker)
    add("worker_inactive", i.inactiveWorker.userId, {
      title: "주 담당자 계정이 비활성인데 사례는 진행 중입니다",
      a: { label: "사례 주 담당자", text: i.inactiveWorker.name, source: `case:${i.caseId}.primary_worker_id` },
      b: { label: "담당자 계정", text: "비활성", source: i.inactiveWorker.userId },
      caveat: "휴직·인사이동 처리 중일 수 있습니다. 담당자를 다시 지정해야 아침 요약 자동 준비와 알림이 이어집니다.",
      href: `/cases/${i.caseId}`,
    });

  const m = i.monitoring;
  if (m && !m.planChangeNeeded && m.statusChange.trim() === "" && dayDiff(m.checkedDate, i.today) <= T.monitoringLookbackDays) {
    const known = i.openSignals.filter((s) => { const d = dayDiff(s.date, m.checkedDate); return d >= 0 && d <= T.signalBeforeCheckDays; });
    if (known.length)
      add("monitoring_signal", m.id, {
        title: "모니터링 기록은 '변화 없음'인데 같은 시기 웨어러블 신호가 미검토입니다",
        a: { label: `모니터링 기록 (${m.checkedDate})`, text: "상태 변화 기재 없음 · 계획 변경 필요 없음", source: m.id },
        b: { label: `웨어러블 확인 필요 신호 ${known.length}건`, text: `${known.slice(-SHOWN).map((s) => `${s.date} ${s.message}`).join(" / ")}${more(known.length)}`,
          source: `${known.slice(-SHOWN).map((s) => s.id).join(",")}${more(known.length)}` },
        caveat: "모니터링에서 직접 확인하고 문제없다고 본 것일 수 있습니다. 그렇다면 신호를 검토 완료로 처리해 주세요.",
        href: `/cases/${i.caseId}?tab=wearable`,
      });
  }

  const s = i.latestSummary;
  if (s && s.steps !== null && s.wearMinutes < T.wearMinutesBelow && s.steps >= T.stepsAtLeast)
    add("wear_steps", s.id, {
      title: `${s.date} 착용 시간은 ${s.wearMinutes}분인데 걸음 수는 ${s.steps.toLocaleString("ko-KR")}보입니다`,
      a: { label: `일 요약 (${s.date})`, text: `착용 ${s.wearMinutes}분`, source: `${s.id}.wear_minutes` },
      b: { label: `일 요약 (${s.date})`, text: `걸음 ${s.steps.toLocaleString("ko-KR")}보`, source: `${s.id}.steps` },
      caveat: "기기의 착용 감지가 틀렸거나 다른 사람이 착용했을 수 있습니다. 이 날의 값은 평소 비교에 쓰기 전에 확인이 필요합니다.",
      href: `/cases/${i.caseId}?tab=wearable`,
    });

  const ap = i.approvedMorning;
  if (ap && s && Date.parse(s.receivedAt) > Date.parse(ap.approvedAt))
    add("summary_after_approval", ap.draftId, {
      title: "아침 안부 요약을 승인한 뒤에 새 데이터가 들어왔습니다",
      a: { label: "승인한 아침 안부 요약", text: `승인 ${hm(ap.approvedAt)}`, source: ap.draftId },
      b: { label: `일 요약 (${s.date})`, text: `수신 ${hm(s.receivedAt)}`, source: s.id },
      caveat: "같은 날 데이터가 다시 동기화된 것일 수 있습니다. 승인한 요약에 반영되지 않은 내용이 있는지 확인해 주세요.",
      href: `/cases/${i.caseId}?tab=ai`,
    });

  for (const d of i.completedDispatchOpenAlert)
    add("dispatch_alert", d.dispatchId, {
      title: "출동은 완료됐는데 알림이 종결되지 않았습니다",
      a: { label: "출동", text: `완료 ${hm(d.closedAt)}`, source: d.dispatchId },
      b: { label: "관제 알림", text: `${d.alertMessage} — 상태 ${d.alertStatus === "open" ? "미확인" : "확인 중"}`, source: d.alertId },
      caveat: "현장 확인 뒤에도 지켜보는 중일 수 있습니다. 끝났다면 알림을 종결해 주세요.",
      href: `/control?focus=${i.caseId}`,
    });

  return out;
}
