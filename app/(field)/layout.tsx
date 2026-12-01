import Link from "next/link";
import { redirect } from "next/navigation";
import { LogoutButton } from "@/components/client/ApiForm";
import { ROLE_LABEL } from "@/lib/domain/enums";
import { primaryRole } from "@/lib/server/auth/session";
import { storageMode } from "@/lib/server/db/client";
import { withPage } from "@/lib/server/page";

export const dynamic = "force-dynamic";

/** Mobile shell for field staff: compact header, no sidebar. Same session, RLS and service checks as the desktop app. */
export default async function FieldLayout({ children }: { children: React.ReactNode }) {
  const actor = await withPage(async (_tx, a) => a);
  const role = primaryRole(actor);
  if (!role) redirect("/login");
  const desktop = role === "service_provider" ? "/provider" : role === "auditor" ? "/audit" : "/control";
  return (
    <div className="fld-shell">
      <a className="skip-link" href="#main">본문 바로가기</a>
      <header className="fld-top">
        <div>
          <strong>늘곁 현장</strong>
          <span>{actor.name} · {ROLE_LABEL[role]}</span>
        </div>
        <nav aria-label="계정" className="fld-top-actions">
          <Link href={desktop} className="btn btn-sm">PC 화면</Link>
          <LogoutButton />
        </nav>
      </header>
      {(!storageMode().persistent || actor.isDemoAccount) && (
        <div className="fld-demo" role="note">DEMO · 인물·위치·수치는 모두 합성 데이터입니다.</div>
      )}
      <main id="main" className="fld-main" tabIndex={-1}>{children}</main>
    </div>
  );
}
