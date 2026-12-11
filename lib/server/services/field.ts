/**
 * 현장 인력용 모바일 (docs/FIELD_MOBILE.md).
 *  - Case managers (and admins): their dispatches, their subjects (status, consented readings, location view, open alerts),
 *    today's visits for their subjects. Built on controlOverview, so region scope and consent rules are identical.
 *  - Provider staff: ONLY their organisation's visits today, with check-in (시작·완료·미방문). No readings, no location,
 *    no alerts — providers never see wearable data (same boundary as service referrals).
 */
import { z } from "zod";
import { SUBJECT_STATUSES, type SubjectStatus } from "../../domain/control";
import type { Actor } from "../auth/session";
import { hasRole } from "../auth/session";
import { audit } from "../audit";
import { assertCaseWrite, isAdmin, isStaff } from "../authz";
import type { Db } from "../db/client";
import { badTransition, forbidden, notFound } from "../errors";
import { controlOverview } from "./control";
import { notify } from "./common";

const KST_TODAY = `(now() AT TIME ZONE 'Asia/Seoul')::date`;
const visitDay = (col: string) => `(${col} AT TIME ZONE 'Asia/Seoul')::date`;
const PRIORITY = Object.fromEntries(SUBJECT_STATUSES.map((s, i) => [s, i])) as Record<SubjectStatus, number>;

export type FieldVisit = {
  id: string; caseId: string; caseCode: string; name: string; ageBand: string | null; region: string;
  serviceType: string; provider: string; scheduledAt: string; status: string; staffLabel: string; note: string; missedReason: string | null;
};

async function visitsToday(tx: Db, where: string, params: unknown[]): Promise<FieldVisit[]> {
  const rows = await tx.query<any>(
    `SELECT v.id, v.case_id, c.case_code, r.display_name, r.age_band, ru.name AS region, v.service_type, p.name AS provider,
            v.scheduled_at, v.status, v.staff_label, v.note, v.missed_reason
       FROM service_visits v JOIN care_cases c ON c.id = v.case_id JOIN care_recipients r ON r.id = c.recipient_id
       JOIN region_units ru ON ru.id = c.region_unit_id JOIN service_providers p ON p.id = v.provider_id
      WHERE ${visitDay("v.scheduled_at")} = ${KST_TODAY} AND ${where} ORDER BY v.scheduled_at`,
    params,
  );
  return rows.map((v) => ({
    id: v.id, caseId: v.case_id, caseCode: v.case_code, name: v.display_name, ageBand: v.age_band, region: v.region, serviceType: v.service_type,
    provider: v.provider, scheduledAt: new Date(v.scheduled_at).toISOString(), status: v.status, staffLabel: v.staff_label, note: v.note, missedReason: v.missed_reason,
  }));
}

export async function fieldHome(tx: Db, actor: Actor, now = new Date()) {
  if (isStaff(actor)) {
    const o = await controlOverview(tx, actor, now, { auditAs: "field.view" });
    const admin = isAdmin(actor);
    const mineIds = new Set(o.subjects.filter((s) => admin || s.workerId === actor.id).map((s) => s.caseId));
    const subjects = o.subjects.filter((s) => mineIds.has(s.caseId)).sort((a, b) => PRIORITY[a.status] - PRIORITY[b.status]);
    const dispatches = o.dispatches
      .filter((d) => (admin ? true : d.assigneeId === actor.id))
      .map((d) => ({ ...d, subject: o.subjects.find((s) => s.caseId === d.caseId) ?? null }));
    const visits = mineIds.size ? await visitsToday(tx, `v.case_id = ANY($1)`, [[...mineIds]]) : [];
    // conflicts for my cases only; the overview's next actions already target the signed-in actor's own dispatches
    const conflicts = o.conflicts.filter((c) => mineIds.has(c.caseId));
    const mineAction = (a: (typeof o.nextActions)[number]) => {
      const m = /[?&]focus=([^&#]+)|\/cases\/([^?/#]+)/.exec(a.href);
      const caseId = m?.[1] ?? m?.[2];
      return !caseId || mineIds.has(caseId);
    };
    const nextActions = o.nextActions.filter((a) => a.kind !== "record_conflict" && mineAction(a));
    return { kind: "staff" as const, asOf: o.asOf, dispatches, subjects, visits, conflicts, nextActions };
  }
  if (hasRole(actor, "service_provider") && actor.providerId) {
    const visits = await visitsToday(tx, `v.provider_id = $1`, [actor.providerId]);
    await audit(tx, actor, "field.view", { type: "field" }, "success", { visits: visits.length });
    return { kind: "provider" as const, asOf: now.toISOString(), visits };
  }
  throw forbidden();
}
export type FieldHome = Awaited<ReturnType<typeof fieldHome>>;

export const visitUpdateBody = z.object({
  status: z.enum(["in_progress", "completed", "missed"]),
  note: z.string().trim().max(500).optional().default(""),
  missedReason: z.string().trim().max(300).optional(),
}).strict().refine((b) => b.status !== "missed" || (b.missedReason?.length ?? 0) >= 2, { message: "미방문 사유를 적어야 합니다.", path: ["missedReason"] });

const VISIT_NEXT: Record<string, string[]> = { scheduled: ["in_progress", "missed"], in_progress: ["completed"], completed: [], missed: [] };

/** Check-in: the visit's provider staff, or a staff member who may write the case. */
export async function updateVisit(tx: Db, actor: Actor, visitId: string, b: z.infer<typeof visitUpdateBody>) {
  const [v] = await tx.query<{ case_id: string; provider_id: string; status: string; service_type: string }>(
    `SELECT case_id, provider_id, status, service_type FROM service_visits WHERE id = $1 FOR UPDATE`, [visitId]);
  if (!v) throw notFound("방문 일정");
  if (hasRole(actor, "service_provider")) {
    if (actor.providerId !== v.provider_id) throw notFound("방문 일정");
  } else await assertCaseWrite(tx, actor, v.case_id);
  if (!VISIT_NEXT[v.status]?.includes(b.status)) throw badTransition(v.status, b.status);
  await tx.query(
    `UPDATE service_visits SET status = $2,
        started_at = CASE WHEN $2 = 'in_progress' THEN now() ELSE started_at END,
        completed_at = CASE WHEN $2 = 'completed' THEN now() ELSE completed_at END,
        note = CASE WHEN $3 = '' THEN note ELSE $3 END, missed_reason = $4, updated_by = $5, updated_at = now()
      WHERE id = $1`,
    [visitId, b.status, b.note, b.status === "missed" ? b.missedReason : null, actor.id],
  );
  if (b.status === "missed") {
    const [c] = await tx.query<{ primary_worker_id: string | null; case_code: string }>(`SELECT primary_worker_id, case_code FROM care_cases WHERE id = $1`, [v.case_id]);
    await notify(tx, actor.tenantId, c?.primary_worker_id, "visit_missed", `${c?.case_code ?? ""} 방문 서비스 미방문 보고`, `/cases/${v.case_id}?tab=services`);
  }
  await audit(tx, actor, "visit.update", { type: "service_visit", id: visitId }, "success", { from: v.status, to: b.status });
  return { ok: true };
}
