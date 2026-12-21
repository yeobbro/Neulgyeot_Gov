"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, errorText } from "./api";
import { VoiceDictation } from "./VoiceDictation";

function useSend() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const send = async (url: string, body: unknown, okText: string) => {
    setBusy(true);
    setErr(null);
    const r = await api(url, { body });
    setBusy(false);
    if (!r.ok) return setErr(errorText(r.error)), false;
    setDone(okText);
    router.refresh();
    return true;
  };
  return { busy, err, done, send };
}

/** 출동: 수락 → 현장 도착 → 완료(현장 확인 내용 필수, 상담 기록으로 저장). */
export function DispatchFlow({ id, status }: { id: string; status: string }) {
  const { busy, err, done, send } = useSend();
  const [note, setNote] = useState("");
  const next = status === "requested" ? { to: "accepted", label: "출동 수락" } : status === "accepted" ? { to: "on_site", label: "현장 도착" } : null;
  return (
    <div className="fld-actions">
      {next && <button type="button" className="fld-btn primary" disabled={busy} onClick={() => send(`/api/dispatches/${id}`, { status: next.to }, `${next.label} 처리했습니다.`)} data-testid={`fld-dispatch-${next.to}`}>{next.label}</button>}
      {status === "on_site" && (
        <>
          <label className="fld-label" htmlFor={`note-${id}`}>현장 확인 내용 (상담 기록으로 저장됩니다)</label>
          <textarea id={`note-${id}`} rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="예: 대상자 의식·거동 확인, 미열로 보건소 방문진료 연계 요청" />
          <VoiceDictation value={note} onChange={setNote} maxLength={500} targetId={`note-${id}`} />
          <button type="button" className="fld-btn primary" disabled={busy || note.trim().length < 2} onClick={() => send(`/api/dispatches/${id}`, { status: "completed", note }, "출동을 완료하고 상담 기록에 저장했습니다.")} data-testid="fld-dispatch-complete">출동 완료</button>
        </>
      )}
      {done && <p className="fld-ok" role="status">{done}</p>}
      {err && <p className="fld-err" role="alert">{err}</p>}
    </div>
  );
}

/** 방문 체크인: 시작 → 완료, 또는 미방문(사유 필수 → 담당 사례관리자에게 알림). */
export function VisitCheckin({ id, status }: { id: string; status: string }) {
  const { busy, err, done, send } = useSend();
  const [mode, setMode] = useState<"none" | "complete" | "missed">("none");
  const [text, setText] = useState("");
  if (status === "completed" || status === "missed") return null;
  return (
    <div className="fld-actions">
      {status === "scheduled" && mode === "none" && (
        <div className="fld-row">
          <button type="button" className="fld-btn primary" disabled={busy} onClick={() => send(`/api/visits/${id}`, { status: "in_progress" }, "방문을 시작했습니다.")} data-testid={`fld-visit-start-${id}`}>방문 시작</button>
          <button type="button" className="fld-btn" onClick={() => setMode("missed")}>미방문</button>
        </div>
      )}
      {status === "in_progress" && mode === "none" && (
        <button type="button" className="fld-btn primary" onClick={() => setMode("complete")} data-testid={`fld-visit-complete-${id}`}>방문 완료</button>
      )}
      {mode !== "none" && (
        <>
          <label className="fld-label" htmlFor={`v-${id}`}>{mode === "missed" ? "미방문 사유 (필수 · 담당자에게 알림)" : "방문 메모 (선택)"}</label>
          <textarea id={`v-${id}`} rows={2} maxLength={mode === "missed" ? 300 : 500} value={text} onChange={(e) => setText(e.target.value)}
            placeholder={mode === "missed" ? "예: 부재중, 전화 3회 미응답" : "예: 식사 배달, 상태 양호"} />
          <VoiceDictation value={text} onChange={setText} maxLength={mode === "missed" ? 300 : 500} targetId={`v-${id}`} />
          <div className="fld-row">
            <button type="button" className="fld-btn primary" disabled={busy || (mode === "missed" && text.trim().length < 2)} data-testid={`fld-visit-save-${id}`}
              onClick={() => send(`/api/visits/${id}`, mode === "missed" ? { status: "missed", missedReason: text } : { status: "completed", note: text }, mode === "missed" ? "미방문을 보고했습니다." : "방문을 완료했습니다.")}>
              {mode === "missed" ? "미방문 보고" : "완료 저장"}
            </button>
            <button type="button" className="fld-btn" onClick={() => { setMode("none"); setText(""); }}>취소</button>
          </div>
        </>
      )}
      {done && <p className="fld-ok" role="status">{done}</p>}
      {err && <p className="fld-err" role="alert">{err}</p>}
    </div>
  );
}
