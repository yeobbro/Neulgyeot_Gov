/**
 * 아침 안부 요약 일괄 생성 (morning batch).
 *
 * Once a day (KST) the system prepares a `morning_check` RULE draft for every ring (daily-sync) wearer with an
 * active wearable consent, on behalf of the case's primary worker, so the worker finds it ready in the morning.
 * If the tenant's AI switch is on, an AI proposal job is queued for it as well (the AI worker polishes it later).
 *
 * Rules:
 *  - Not an HTTP endpoint. It runs inside the worker process (scripts/ai-worker.mts), a one-shot command
 *    (scripts/morning-batch.mts, for an OS scheduler), or the local in-process demo (instrumentation.ts).
 *  - Idempotent per case per KST date: if a morning_check rule draft already exists today (made by the batch or by
 *    the worker by hand), nothing is created. A per-case advisory lock covers two batch runs at the same time.
 *  - Authorisation is the primary worker's own: the draft is built with their actor (case read), and skipped if
 *    the worker is inactive or no longer has access. Nothing is approved; a person still reviews every draft.
 *  - The audit entry has no actor (the system did it) and records `onBehalfOf` and `origin: morning_batch`.
 *  - Each case runs in its own short tenant transaction, so one failure never blocks the others.
 *  - Logs carry ids and counts only.
 */
import { profileOf } from "../../domain/devices";
import { loadActor } from "../auth/session";
import { withTenant, type Db } from "../db/client";
import { AppError } from "../errors";
import { storeRuleDraft } from "../services/ai";
import { enqueueDraftJob } from "./jobs";

export type MorningSkip = "realtime_device" | "already_exists" | "no_worker" | "worker_inactive" | "not_permitted" | "error";
export type MorningBatchResult = {
  tenantId: string; date: string; candidates: number; created: number; aiQueued: number;
  skipped: Partial<Record<MorningSkip, number>>; draftIds: string[];
};
type Log = (event: string, data: Record<string, string | number | boolean | null>) => void;

/** Owner-connection read of tenant ids only (no content). */
export async function listTenantIds(db: Db): Promise<string[]> {
  return (await db.query<{ id: string }>(`SELECT id FROM tenants ORDER BY id`)).map((r) => r.id);
}

const existsToday = `EXISTS (SELECT 1 FROM ai_drafts a WHERE a.case_id = c.id AND a.kind = 'morning_check' AND a.draft_group_id = a.id
                     AND (a.created_at AT TIME ZONE 'Asia/Seoul')::date = (now() AT TIME ZONE 'Asia/Seoul')::date)`;

export async function runMorningBatch(db: Db, o: { tenantId: string; queueAi?: boolean; log?: Log }): Promise<MorningBatchResult> {
  const { tenantId } = o;
  const { date, aiEnabled, rows } = await withTenant(db, tenantId, async (tx) => {
    const [{ today }] = await tx.query<{ today: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date, 'YYYY-MM-DD') AS today`);
    const [s] = await tx.query<{ ai_enabled: boolean }>(`SELECT ai_enabled FROM tenant_settings WHERE tenant_id = $1`, [tenantId]);
    const rows = await tx.query<{ case_id: string; worker_id: string | null; device_profile: string; exists_today: boolean }>(
      `SELECT DISTINCT ON (c.id) c.id AS case_id, c.primary_worker_id AS worker_id, d.device_profile, ${existsToday} AS exists_today
         FROM care_cases c
         JOIN wearable_devices d ON d.case_id = c.id AND d.status = 'active'
        WHERE c.status NOT IN ('CLOSED', 'WITHDRAWN')
          AND EXISTS (SELECT 1 FROM wearable_consents w WHERE w.case_id = c.id AND w.status = 'active')
        ORDER BY c.id, d.created_at DESC`,
    );
    return { date: today, aiEnabled: Boolean(s?.ai_enabled), rows };
  });

  const result: MorningBatchResult = { tenantId, date, candidates: 0, created: 0, aiQueued: 0, skipped: {}, draftIds: [] };
  const skip = (r: MorningSkip) => (result.skipped[r] = (result.skipped[r] ?? 0) + 1);

  for (const row of rows) {
    // ring-style daily summaries only; real-time devices are watched on the control board instead
    if (profileOf(row.device_profile)?.realtimeReadings !== false) { skip("realtime_device"); continue; }
    result.candidates++;
    if (row.exists_today) { skip("already_exists"); continue; }
    if (!row.worker_id) { skip("no_worker"); continue; }
    try {
      const outcome = await withTenant(db, tenantId, async (tx) => {
        await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`morning:${tenantId}:${row.case_id}:${date}`]);
        const [again] = await tx.query<{ e: boolean }>(`SELECT ${existsToday} AS e FROM care_cases c WHERE c.id = $1`, [row.case_id]);
        if (again?.e) return "already_exists" as const;
        const actor = await loadActor(tx, row.worker_id!);
        if (!actor || actor.tenantId !== tenantId) return "worker_inactive" as const;
        const draft = await storeRuleDraft(tx, actor, { kind: "morning_check", caseId: row.case_id }, { origin: "morning_batch", auditActor: null });
        let queued = false;
        if (aiEnabled && o.queueAi !== false) {
          const { created } = await enqueueDraftJob(tx, actor, { draftId: draft.id, idempotencyKey: `morning:${row.case_id}:${date}` });
          queued = created;
        }
        return { draftId: draft.id, queued };
      });
      if (typeof outcome === "string") { skip(outcome); continue; }
      result.created++;
      result.draftIds.push(outcome.draftId);
      if (outcome.queued) result.aiQueued++;
    } catch (e) {
      // 403/404: the worker lost access to the case (moved region, reassigned). Anything else: logged by class only.
      if (e instanceof AppError && (e.status === 403 || e.status === 404)) skip("not_permitted");
      else {
        skip("error");
        o.log?.("morning_batch_case_error", { tenant: tenantId, case: row.case_id, error: e instanceof Error ? e.name : "error" });
      }
    }
  }
  o.log?.("morning_batch", {
    tenant: tenantId, date, candidates: result.candidates, created: result.created, aiQueued: result.aiQueued,
    skipped: Object.values(result.skipped).reduce((a, b) => a + (b ?? 0), 0),
  });
  return result;
}

export async function runMorningBatchAll(db: Db, o: { tenants?: () => Promise<string[]>; queueAi?: boolean; log?: Log } = {}) {
  const out: MorningBatchResult[] = [];
  for (const tenantId of await (o.tenants ?? (() => listTenantIds(db)))()) out.push(await runMorningBatch(db, { tenantId, queueAi: o.queueAi, log: o.log }));
  return out;
}

/* ------------------------------------------------------------------------------------------------ schedule */
const KST_MS = 9 * 3_600_000;

/** Parses "HH:MM" (KST). Throws on anything else so a typo never silently disables the batch. */
export function parseBatchTime(at: string): { h: number; m: number } {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(at.trim());
  if (!m) throw new Error(`MORNING_BATCH_AT must be HH:MM (KST), got "${at}"`);
  return { h: Number(m[1]), m: Number(m[2]) };
}

/** Today's (KST) run instant for `at`. */
function todayRunAt(now: Date, at: string): number {
  const { h, m } = parseBatchTime(at);
  const k = new Date(now.getTime() + KST_MS); // wall clock in KST, read with UTC getters
  return Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate(), h, m) - KST_MS;
}

/** The next run strictly after `now` at `at` KST. */
export function nextRunAt(now: Date, at: string): Date {
  const t = todayRunAt(now, at);
  return new Date(t > now.getTime() ? t : t + 86_400_000);
}

/** True if today's (KST) run time has already passed: used to catch up once after a restart. */
export function isPastToday(now: Date, at: string): boolean {
  return now.getTime() >= todayRunAt(now, at);
}

/**
 * Runs the batch every day at `at` (KST). On start, if today's time has passed it runs once right away
 * (idempotent: cases that already have today's draft are skipped). Never throws out of the timer.
 */
export class MorningScheduler {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<unknown> | null = null;
  private stopped = false;
  constructor(private o: { db: Db; at: string; tenants?: () => Promise<string[]>; queueAi?: boolean; log?: Log; now?: () => Date }) {
    parseBatchTime(o.at);
  }
  private now() {
    return this.o.now?.() ?? new Date();
  }
  async runNow() {
    if (this.running) return this.running;
    this.running = runMorningBatchAll(this.o.db, { tenants: this.o.tenants, queueAi: this.o.queueAi, log: this.o.log })
      .catch((e) => this.o.log?.("morning_batch_error", { error: e instanceof Error ? e.name : "error" }))
      .finally(() => (this.running = null));
    return this.running;
  }
  private schedule() {
    if (this.stopped) return;
    const next = nextRunAt(this.now(), this.o.at);
    this.o.log?.("morning_batch_scheduled", { next: next.toISOString() });
    this.timer = setTimeout(() => void this.runNow().then(() => this.schedule()), Math.min(next.getTime() - this.now().getTime(), 2 ** 31 - 1));
    this.timer.unref?.();
  }
  start() {
    if (isPastToday(this.now(), this.o.at)) void this.runNow();
    this.schedule();
    return this;
  }
  async stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.running;
  }
}
