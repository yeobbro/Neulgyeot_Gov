/**
 * 업무 보조 카드 — "다음 할 일" and "기록 불일치 후보". Server components, read-only.
 * Both come from fixed rules (lib/domain/next-actions.ts, lib/domain/record-conflicts.ts); no language model is involved.
 */
import Link from "next/link";
import { NEXT_ACTION_LABEL, type NextAction } from "@/lib/domain/next-actions";
import { CONFLICT_RULE_LABEL, type RecordConflict } from "@/lib/domain/record-conflicts";

export function NextActionCard({ actions, compact = false }: { actions: NextAction[]; compact?: boolean }) {
  const [first, ...rest] = actions;
  return (
    <section className={`panel wa-card ${compact ? "wa-compact" : ""}`} aria-labelledby="wa-next-h" data-testid="next-actions">
      <div className="wa-head">
        <h2 id="wa-next-h">다음 할 일</h2>
        <span className="muted">정해진 업무 순서로 고릅니다 · AI 판단 아님</span>
      </div>
      {!first ? <p className="muted wa-empty">지금 바로 처리할 일이 없습니다.</p> : (
        <>
          <Link href={first.href} className={`wa-first k-${first.kind}`}>
            <span className="wa-kind">{NEXT_ACTION_LABEL[first.kind]}</span>
            <strong>{first.title}</strong>
            <span className="wa-reason">{first.reason}</span>
            <span aria-hidden="true" className="wa-go">›</span>
          </Link>
          {rest.length > 0 && (
            <ol className="wa-rest" start={2}>
              {rest.slice(0, compact ? 3 : 5).map((a) => (
                <li key={a.id}><Link href={a.href}><span className="wa-kind">{NEXT_ACTION_LABEL[a.kind]}</span> {a.title}</Link></li>
              ))}
              {rest.length > (compact ? 3 : 5) && <li className="muted">외 {rest.length - (compact ? 3 : 5)}건</li>}
            </ol>
          )}
        </>
      )}
    </section>
  );
}

type Shown = RecordConflict & { name?: string; caseCode?: string };

export function ConflictList({ conflicts, compact = false }: { conflicts: Shown[]; compact?: boolean }) {
  if (conflicts.length === 0) return null;
  return (
    <section className={`panel wa-card ${compact ? "wa-compact" : ""}`} aria-labelledby="wa-conf-h" data-testid="record-conflicts">
      <div className="wa-head">
        <h2 id="wa-conf-h">기록 불일치 후보 ({conflicts.length}건)</h2>
        <span className="muted">정해진 규칙으로 두 기록을 비교한 결과입니다 · AI 추정 아님</span>
      </div>
      <p className="wa-note">어느 쪽이 틀렸는지는 판단하지 않습니다. 두 기록을 열어 확인한 뒤 필요한 쪽을 고쳐 주세요. 고치면 목록에서 사라집니다.</p>
      <ul className="wa-conflicts">
        {conflicts.map((c) => (
          <li key={c.id}>
            <div className="wa-c-title">
              {c.name && <strong>{c.name}</strong>} {c.caseCode && <small className="muted">{c.caseCode}</small>}
              <span className="wa-rule">{CONFLICT_RULE_LABEL[c.rule]}</span>
            </div>
            <p className="wa-c-what">{c.title}</p>
            <dl className="wa-sides">
              {[c.a, c.b].map((s, i) => (
                <div key={i}>
                  <dt>{s.label}</dt>
                  <dd>{s.text}<small className="wa-src" title="기록 번호">{s.source}</small></dd>
                </div>
              ))}
            </dl>
            <p className="wa-caveat">{c.caveat} <Link href={c.href}>기록 열기 ›</Link></p>
          </li>
        ))}
      </ul>
    </section>
  );
}
