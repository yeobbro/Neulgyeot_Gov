/**
 * 다음 할 일 (next action) — one ordered list for the signed-in staff member, built from what the control overview
 * already holds. The order is a fixed WORK order; no model takes part and it is not a clinical urgency ranking beyond
 * the alert severities the control view already uses.
 *
 *   1 긴급 알림 미확인  2 내 출동  3 주의 알림 미확인  4 오늘 먼저 확인(웨어러블 우선순위)  5 아침 안부 요약 검토  6 기록 불일치 후보
 */
export const NEXT_ACTION_KINDS = ["urgent_alert", "my_dispatch", "caution_alert", "check_first", "morning_review", "record_conflict"] as const;
export type NextActionKind = (typeof NEXT_ACTION_KINDS)[number];
export const NEXT_ACTION_LABEL: Record<NextActionKind, string> = {
  urgent_alert: "긴급 알림",
  my_dispatch: "내 출동",
  caution_alert: "주의 알림",
  check_first: "오늘 먼저 확인",
  morning_review: "아침 요약 검토",
  record_conflict: "기록 불일치",
};

export type NextAction = { id: string; kind: NextActionKind; title: string; reason: string; href: string };

export type NextActionInput = {
  actorId: string;
  feed: { id: string; source: "alert" | "signal"; caseId: string; severity: "urgent" | "caution"; status: string; message: string; name: string }[];
  dispatches: { id: string; caseId: string; name: string; status: string; assigneeId: string }[];
  morning: { caseId: string; name: string; todayCheck: boolean; openSignals: number; todayDraft: { id: string; state: string } | null; priority: { reasons?: string[] } | null }[];
  conflicts: { id: string; caseId: string; title: string; href: string }[];
  nameOf: (caseId: string) => string;
};

const DISPATCH_STEP: Record<string, string> = { requested: "수락하기", accepted: "현장 도착 처리하기", on_site: "확인 결과 남기고 완료하기" };

export function nextActions(i: NextActionInput): NextAction[] {
  const out: NextAction[] = [];
  const alerts = i.feed.filter((f) => f.source === "alert" && f.status === "open");
  for (const a of alerts.filter((f) => f.severity === "urgent"))
    out.push({ id: `alert:${a.id}`, kind: "urgent_alert", title: `${a.name} 님 긴급 알림 확인하기`, reason: a.message, href: `/control?focus=${a.caseId}` });
  for (const d of i.dispatches.filter((x) => x.assigneeId === i.actorId && DISPATCH_STEP[x.status]))
    out.push({ id: `dispatch:${d.id}`, kind: "my_dispatch", title: `${d.name} 님 출동 ${DISPATCH_STEP[d.status]}`, reason: "나에게 온 출동 요청", href: "/field" });
  for (const a of alerts.filter((f) => f.severity === "caution"))
    out.push({ id: `alert:${a.id}`, kind: "caution_alert", title: `${a.name} 님 주의 알림 확인하기`, reason: a.message, href: `/control?focus=${a.caseId}` });
  for (const m of i.morning.filter((x) => x.todayCheck))
    out.push({
      id: `first:${m.caseId}`, kind: "check_first", title: `${m.name} 님 먼저 확인하기`,
      reason: m.priority?.reasons?.[0] ?? (m.openSignals ? `확인 필요 신호 ${m.openSignals}건` : "웨어러블 확인 우선순위 상위"), href: `/cases/${m.caseId}?tab=wearable`,
    });
  const ready = i.morning.filter((x) => x.todayDraft?.state === "ready");
  if (ready.length)
    out.push({
      id: "morning", kind: "morning_review", title: `아침 안부 요약 ${ready.length}건 검토하기`,
      reason: ready.map((x) => x.name).join(", "), href: `/cases/${ready[0].caseId}?tab=ai`,
    });
  if (i.conflicts.length)
    out.push({
      id: "conflicts", kind: "record_conflict", title: `서로 다른 기록 ${i.conflicts.length}건 확인하기`,
      reason: i.conflicts.slice(0, 2).map((c) => `${i.nameOf(c.caseId)}: ${c.title}`).join(" / "), href: i.conflicts[0].href,
    });
  return out;
}
