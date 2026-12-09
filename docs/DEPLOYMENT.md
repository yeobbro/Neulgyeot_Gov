# 배포

## 환경변수
| 이름 | 필수 | 설명 |
|---|---|---|
| `DATABASE_URL` | 운영 필수 | Managed PostgreSQL. 없으면 인메모리 DEMO(비영구) |
| `SESSION_SECRET` | 운영 필수(32자+) | `DEMO_MODE=true`면 경고 후 데모용 고정 값 사용 — 실데이터 금지 |
| `APP_URL` | 권장 | 배포 URL |
| `DEMO_MODE` | | `true`: 합성 데이터 데모(데모 로그인, 비영구 DB 허용) |
| `AI_FEATURE_ENABLED`, `ANTHROPIC_API_KEY`, `AI_MODEL` | **사용 안 함** | 외부 LLM 경로는 코드에서 제거됨. 설정해도 동작하지 않음 |
| `AI_PROVIDER` | 선택 | 비우면 규칙만. `local_llm` = 로컬 LLM, `ai_intelligence` = AI Intelligence 서버. 워커(`scripts/ai-worker.mts` 또는 `AI_INPROCESS_WORKER`)만 읽음 |
| `LOCAL_LLM_BASE_URL`, `LOCAL_LLM_MODEL`, `LOCAL_LLM_API_KEY`, `LOCAL_LLM_TIMEOUT_MS`, `LOCAL_LLM_MAX_TOKENS` | `local_llm`일 때 | OpenAI 호환 추론 서버. 기본 `http://127.0.0.1:11434`(Ollama). http는 localhost·사설망만 허용 → [LOCAL_LLM.md](LOCAL_LLM.md) |
| `AI_INPROCESS_WORKER` | 선택 | `true`면 `next start` 프로세스 안에서 작업 워커 실행(단일 장비 데모용). Vercel과 `DEMO_MODE` 없는 운영에서는 거부 |
| `MORNING_BATCH_AT` | 선택 | 예: `07:00`(한국 시간). 매일 이 시각에 링 착용자의 아침 안부 요약 초안을 미리 만듭니다. `scripts/ai-worker.mts`나 단일 장비 데모(`next start`)에서만 동작하고 Vercel에서는 거부. 한 번만 돌리려면 `scripts/morning-batch.mts` |
| `AI_INTELLIGENCE_URL`, `AI_INTELLIGENCE_TENANT_TOKENS`, `AI_INTELLIGENCE_TIMEOUT_MS` | `ai_intelligence`일 때 | → [AI_PROVIDER_INTEGRATION.md](AI_PROVIDER_INTEGRATION.md) |
| `HOSPITAL_INTEGRATION_DEMO_KEY` | 선택 | 데모 연계 키 교체 |

## 운영 기동 규칙
- `NODE_ENV=production` + `DATABASE_URL` 없음 + `DEMO_MODE≠true` → DB 초기화 실패(의도된 안전장치, `/api/health` 503).
- DB 연결 시: `npm run db:migrate`로 스키마·RLS 적용. 앱 역할 `neulgyeot_app` 생성 권한(CREATEROLE)이 필요.

## Vercel
- 별도 프로젝트 `neulgyeot-municipality` (기존 `neulgyeot` 프로젝트와 분리)
- Framework: Next.js, Node 22
- 현재 상태와 URL은 TEST_REPORT.md / PR 설명 참고

## 현재 상태 (2026-11-03)
- Vercel 프로젝트 `neulgyeot-municipality` 생성(GitHub `yeobbro/Neulgyeot_Gov` 연결), 환경변수 `DEMO_MODE=true`, `AI_FEATURE_ENABLED=false`
- 최초 Production 빌드(`main` = 초기 커밋, 소스 없음)는 예상대로 실패. PR 병합 후 `main`에서 Production 빌드 예정
- `DATABASE_URL`·`SESSION_SECRET` 미설정 → 인메모리 DEMO DB(비영구), 데모용 세션 키 경고 상태 — 실데이터 사용 금지

## DB 현황과 테스트 방침 (2026-11-06)
- Vercel `neulgyeot-municipality`의 Production·Preview에는 `DEMO_MODE`·`AI_FEATURE_ENABLED`만 있고 `DATABASE_URL`이 없습니다.
- 그래서 두 환경 모두 인스턴스별 인메모리 DB(PGlite)로 동작하고, 영구·스테이징 DB는 없습니다.
- 정식 서비스 전까지 유료 DB는 만들지 않습니다. 마이그레이션·RLS·워커 검증은 로컬/Docker PostgreSQL로 합니다(`docs/LOCAL_POSTGRES_TESTING.md`, `npm run test:pg`).
- `main` 병합은 Vercel Git 연동으로 Production 배포를 자동 생성합니다(PR #1–#3 이력). 병합 전에 이 점을 확인해야 합니다.
- 데모 모드와 영구 DB: Production에서 `DATABASE_URL`이 있으면 공개 대체 세션 키를 쓰지 않습니다. 데모 로그인도 `DEMO_LOGIN=true`를 명시해야만 켜집니다. 배포 전에 `npm run check:env -- --profile=<demo|staging|production|worker>`로 점검합니다.
- 배포 후 점검: `SMOKE_BASE_URL=<url> npm run test:smoke`(읽기 전용). 자세한 내용은 `docs/PRODUCTION_READINESS_CHECKLIST.md`, DB 설계는 `docs/DATABASE_ARCHITECTURE.md`를 참고합니다.
