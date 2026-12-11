/**
 * 기록 불일치 후보 — reads the rows each rule compares (docs/RECORD_CONFLICTS.md). Read-only, rules only (no model).
 * Called from controlOverview with case ids already limited to the actor's region scope; RLS limits the tenant.
 */
import { CONFLICT_THRESHOLDS, caseConflicts, type ConflictInput, type RecordConflict } from "../../domain/record-conflicts";
import type { Db } from "../db/client";

const iso = (v: string | Date | null | undefined) => (v ? new Date(v).toISOString() : null);
const kstDate = (v: string | Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date(v));

export async function conflictsForCases(tx: Db, caseIds: string[], now = new Date()): Promise<RecordConflict[]> {
  if (!caseIds.length) return [];
  const q = <T>(sql: string, extra: unknown[] = []) => tx.query<T & { case_id: string }>(sql, [caseIds, ...extra]);
  const [devices, workers, monitoring, signals, summaries, approved, dispatches] = await Promise.all([
    q<any>(`SELECT d.case_id, d.id, w.id AS consent_id, w.status AS consent_status, w.withdrawn_at FROM wearable_devices d
              JOIN wearable_consents w ON w.id = d.consent_id WHERE d.status = 'active' AND w.status <> 'active' AND d.case_id = ANY($1)`),
    q<any>(`SELECT c.id AS case_id, u.id AS user_id, u.display_name FROM care_cases c JOIN users u ON u.id = c.primary_worker_id
             WHERE NOT u.is_active AND c.id = ANY($1)`),
    q<any>(`SELECT DISTINCT ON (case_id) case_id, id, to_char((checked_at AT TIME ZONE 'Asia/Seoul')::date, 'YYYY-MM-DD') AS checked_date, status_change, plan_change_needed
              FROM monitoring_records WHERE case_id = ANY($1) AND checked_at >= now() - make_interval(days => $2::int) ORDER BY case_id, checked_at DESC`,
      [CONFLICT_THRESHOLDS.monitoringLookbackDays + 1]),
    q<any>(`SELECT case_id, id, to_char(signal_date, 'YYYY-MM-DD') AS date, message FROM wearable_signals WHERE status = 'open' AND case_id = ANY($1) ORDER BY signal_date`),
    q<any>(`SELECT DISTINCT ON (s.case_id) s.case_id, s.id, to_char(s.summary_date, 'YYYY-MM-DD') AS date, s.wear_minutes, s.steps, s.received_at
              FROM wearable_daily_summaries s JOIN wearable_devices d ON d.id = s.device_id AND d.status = 'active'
             WHERE s.case_id = ANY($1) ORDER BY s.case_id, s.summary_date DESC`),
    q<any>(`SELECT DISTINCT ON (a.case_id) a.case_id, a.id, a.reviewed_at FROM ai_drafts a
             WHERE a.case_id = ANY($1) AND a.kind = 'morning_check' AND a.status = 'approved'
               AND (a.created_at AT TIME ZONE 'Asia/Seoul')::date = (now() AT TIME ZONE 'Asia/Seoul')::date ORDER BY a.case_id, a.reviewed_at DESC`),
    q<any>(`SELECT f.case_id, f.id, f.closed_at, al.id AS alert_id, al.status AS alert_status, al.message FROM field_dispatches f
              JOIN control_alerts al ON al.id = f.alert_id WHERE f.status = 'completed' AND al.status <> 'resolved' AND f.case_id = ANY($1)`),
  ]);
  const one = <T extends { case_id: string }>(rows: T[]) => new Map(rows.map((r) => [r.case_id, r]));
  const many = <T extends { case_id: string }>(rows: T[], id: string) => rows.filter((r) => r.case_id === id);
  const [mWorker, mMon, mSum, mAp] = [one(workers), one(monitoring), one(summaries), one(approved)];
  const today = kstDate(now);

  return caseIds.flatMap((id) => {
    const mon = mMon.get(id), sum = mSum.get(id), ap = mAp.get(id), wk = mWorker.get(id);
    const input: ConflictInput = {
      caseId: id, today,
      devicesWithoutConsent: many(devices, id).map((d) => ({ deviceId: d.id, consentId: d.consent_id, consentStatus: d.consent_status, withdrawnAt: iso(d.withdrawn_at) })),
      inactiveWorker: wk ? { userId: wk.user_id, name: wk.display_name } : null,
      monitoring: mon ? { id: mon.id, checkedDate: mon.checked_date, statusChange: mon.status_change, planChangeNeeded: mon.plan_change_needed } : null,
      openSignals: many(signals, id).map((s) => ({ id: s.id, date: s.date, message: s.message })),
      latestSummary: sum ? { id: sum.id, date: sum.date, wearMinutes: sum.wear_minutes, steps: sum.steps, receivedAt: iso(sum.received_at)! } : null,
      approvedMorning: ap ? { draftId: ap.id, approvedAt: iso(ap.reviewed_at)! } : null,
      completedDispatchOpenAlert: many(dispatches, id).map((d) => ({ dispatchId: d.id, closedAt: iso(d.closed_at)!, alertId: d.alert_id, alertStatus: d.alert_status, alertMessage: d.message })),
    };
    return caseConflicts(input);
  });
}
