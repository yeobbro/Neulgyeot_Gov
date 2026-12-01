import { parseBody, route } from "@/lib/server/http";
import { updateVisit, visitUpdateBody } from "@/lib/server/services/field";

/** 방문 체크인: 제공기관 방문인력(자기 기관 일정만) 또는 사례 수정 권한이 있는 담당자. */
export const POST = route<{ id: string }>(async ({ req, params, tx, actor }) => updateVisit(tx, actor, params.id, await parseBody(req, visitUpdateBody)));
