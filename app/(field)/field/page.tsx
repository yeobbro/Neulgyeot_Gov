import Link from "next/link";
import { AlertActions } from "@/components/client/ControlActions";
import { DispatchFlow, VisitCheckin } from "@/components/client/FieldActions";
import { ConflictList, NextActionCard } from "@/components/WorkAssist";
import { StaticMap } from "@/components/StaticMap";
import { DISPATCH_STATUS_LABEL, LOCATION_REASON_LABEL, SUBJECT_STATUS_CHIP, SUBJECT_STATUS_LABEL, VISIT_STATUS_LABEL, type DispatchStatus, type VisitStatus } from "@/lib/domain/control";
import { SERVICE_TYPE_LABEL, type ServiceType } from "@/lib/domain/enums";
import { withPage } from "@/lib/server/page";
import type { Subject } from "@/lib/server/services/control";
import { fieldHome, type FieldVisit } from "@/lib/server/services/field";

export const metadata = { title: "현장" };

const time = (iso: string) => new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  return m < 1 ? "방금" : m < 60 ? `${m}분 전` : m < 1440 ? `${Math.round(m / 60)}시간 전` : `${Math.round(m / 1440)}일 전`;
};

function Chip({ s }: { s: Subject["status"] }) {
  return <span className="ctl-chip" style={{ background: SUBJECT_STATUS_CHIP[s] }}>{SUBJECT_STATUS_LABEL[s]}</span>;
}

function SubjectBody({ s }: { s: Subject }) {
  const r = s.reading;
  const loc = s.location;
  return (
    <>
      {r ? (
        <div className={`fld-vitals ${r.fresh ? "" : "stale"}`}>
          <span><small>심박</small>{r.heartRate ?? "—"}</span>
          <span><small>체온</small>{r.bodyTempC != null ? r.bodyTempC.toFixed(1) : "—"}</span>
          <span><small>SpO₂</small>{r.spo2 ?? "—"}</span>
          <em>{ago(r.at)}{r.fresh ? "" : " · 갱신 지연"}</em>
        </div>
      ) : <p className="muted">{!s.device ? "웨어러블 미연결" : s.device.realtime ? "수신된 측정값 없음" : `일 요약 기기 · ${s.device.lastDailyAt ? ago(s.device.lastDailyAt) : "동기화 없음"}`}</p>}
      {s.device && !s.device.fallSos && <p className="fld-note">이 기기는 낙상·SOS·위치 기능이 없습니다.</p>}
      {s.openAlerts.map((a) => (
        <div key={a.id} className={`fld-alert ${a.severity}`}>
          <p>{a.message}</p>
          <AlertActions id={a.id} status={a.status} />
        </div>
      ))}
      {s.openSignals > 0 && <p className="fld-alert caution">일 요약 확인 필요 신호 {s.openSignals}건 — <Link href={`/cases/${s.caseId}?tab=wearable`}>사례에서 확인</Link></p>}
      {loc.mode !== "none" ? (
        <>
          <StaticMap lat={loc.lat} lng={loc.lng} dashed={loc.mode === "designated"} label={`${s.name} ${loc.mode === "current" ? "실시간 위치" : "지정 위치"} 지도`} />
          <p className="muted fld-small">{loc.mode === "current" ? `실시간 위치 · ${ago(loc.at)}` : `지정 위치(${loc.label}) — ${LOCATION_REASON_LABEL[loc.reason]}`}</p>
        </>
      ) : <p className="muted fld-small">등록된 위치 없음</p>}
      <Link className="fld-link" href={`/cases/${s.caseId}`}>사례 상세 (PC 화면) ›</Link>
    </>
  );
}

function VisitCard({ v, canCheckin }: { v: FieldVisit; canCheckin: boolean }) {
  return (
    <li className={`fld-card visit-${v.status}`}>
      <div className="fld-card-head">
        <strong>{time(v.scheduledAt)}</strong>
        <span>{v.name} <small className="muted">({v.ageBand ?? "—"}) · {v.region}</small></span>
        <span className={`fld-badge v-${v.status}`}>{VISIT_STATUS_LABEL[v.status as VisitStatus] ?? v.status}</span>
      </div>
      <p className="muted fld-small">{SERVICE_TYPE_LABEL[v.serviceType as ServiceType] ?? v.serviceType} · {v.provider} · {v.caseCode}</p>
      {v.note && <p className="fld-small">메모: {v.note}</p>}
      {v.missedReason && <p className="fld-small fld-err">미방문 사유: {v.missedReason}</p>}
      {canCheckin && <VisitCheckin id={v.id} status={v.status} />}
    </li>
  );
}

export default async function FieldPage({ searchParams }: { searchParams: Promise<{ tab?: string; focus?: string }> }) {
  const sp = await searchParams;
  const home = await withPage((tx, actor) => fieldHome(tx, actor), { roles: ["municipal_admin", "case_manager", "service_provider"] });

  if (home.kind === "provider") {
    const left = home.visits.filter((v) => v.status === "scheduled" || v.status === "in_progress").length;
    return (
      <>
        <h1 className="fld-h1">오늘 방문 <small>{home.visits.length}건 · 남은 방문 {left}건</small></h1>
        <p className="muted fld-small">우리 기관에 배정된 오늘 일정만 보입니다. 대상자의 건강 측정값과 위치는 제공기관에 공개되지 않습니다.</p>
        {home.visits.length === 0 ? <p className="fld-empty">오늘 방문 일정이 없습니다.</p> : (
          <ul className="fld-list" data-testid="fld-visits">{home.visits.map((v) => <VisitCard key={v.id} v={v} canCheckin />)}</ul>
        )}
      </>
    );
  }

  const tab = sp.tab === "subjects" || sp.tab === "visits" ? sp.tab : "dispatch";
  const active = home.dispatches.filter((d) => ["requested", "accepted", "on_site"].includes(d.status));
  const doneToday = home.dispatches.filter((d) => !["requested", "accepted", "on_site"].includes(d.status));
  const needs = home.subjects.filter((s) => s.status === "urgent" || s.status === "caution");

  return (
    <>
      {tab === "dispatch" && (
        <>
          <NextActionCard actions={home.nextActions} compact />
          <h1 className="fld-h1">출동 요청 <small>진행 중 {active.length}건</small></h1>
          {active.length === 0 ? <p className="fld-empty">진행 중인 출동 요청이 없습니다.</p> : (
            <ul className="fld-list" data-testid="fld-dispatches">
              {active.map((d) => (
                <li key={d.id} className="fld-card urgent-edge">
                  <div className="fld-card-head">
                    <span className="fld-badge d-status">{DISPATCH_STATUS_LABEL[d.status as DispatchStatus]}</span>
                    <strong>{d.name}</strong>
                    {d.subject && <Chip s={d.subject.status} />}
                  </div>
                  <p className="muted fld-small">{d.caseCode} · {d.subject?.region} · 요청 {ago(d.at)} · 담당 {d.assigneeName}</p>
                  {d.subject && <SubjectBody s={d.subject} />}
                  <DispatchFlow id={d.id} status={d.status} />
                </li>
              ))}
            </ul>
          )}
          {needs.length > 0 && (
            <>
              <h2 className="fld-h2">확인 필요 대상자 {needs.length}명</h2>
              <ul className="fld-list compact">
                {needs.slice(0, 5).map((s) => (
                  <li key={s.caseId} className="fld-card"><Link href={`/field?tab=subjects&focus=${s.caseId}#s-${s.caseId}`} className="fld-row-link"><Chip s={s.status} /> <strong>{s.name}</strong> <small className="muted">{s.region}</small><span aria-hidden="true">›</span></Link></li>
                ))}
              </ul>
            </>
          )}
          <ConflictList conflicts={home.conflicts} compact />
          {doneToday.length > 0 && <p className="muted fld-small">오늘 종료된 출동 {doneToday.length}건: {doneToday.map((d) => `${d.caseCode} ${DISPATCH_STATUS_LABEL[d.status as DispatchStatus]}`).join(" · ")}</p>}
        </>
      )}

      {tab === "subjects" && (
        <>
          <h1 className="fld-h1">내 대상자 <small>{home.subjects.length}명</small></h1>
          <ul className="fld-list" data-testid="fld-subjects">
            {home.subjects.map((s) => (
              <li key={s.caseId} id={`s-${s.caseId}`} className="fld-card">
                <details open={sp.focus === s.caseId}>
                  <summary className="fld-card-head">
                    <Chip s={s.status} />
                    <strong>{s.name}</strong>
                    <small className="muted">({s.ageBand ?? "—"}) · {s.region}</small>
                  </summary>
                  <SubjectBody s={s} />
                </details>
              </li>
            ))}
          </ul>
        </>
      )}

      {tab === "visits" && (
        <>
          <h1 className="fld-h1">오늘 방문 서비스 <small>{home.visits.length}건</small></h1>
          <p className="muted fld-small">담당 대상자에게 오늘 예정된 제공기관 방문입니다. 체크인은 제공기관 방문인력이 합니다.</p>
          {home.visits.length === 0 ? <p className="fld-empty">오늘 방문 일정이 없습니다.</p> : (
            <ul className="fld-list">{home.visits.map((v) => <VisitCard key={v.id} v={v} canCheckin={false} />)}</ul>
          )}
        </>
      )}

      <nav className="fld-tabs" aria-label="현장 메뉴">
        <Link href="/field" aria-current={tab === "dispatch" ? "page" : undefined}>출동{active.length > 0 && <b>{active.length}</b>}</Link>
        <Link href="/field?tab=subjects" aria-current={tab === "subjects" ? "page" : undefined}>대상자{needs.length > 0 && <b className="amber-b">{needs.length}</b>}</Link>
        <Link href="/field?tab=visits" aria-current={tab === "visits" ? "page" : undefined}>방문</Link>
      </nav>
    </>
  );
}
