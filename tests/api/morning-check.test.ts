/**
 * 아침 안부 요약 (morning_check) on the seeded daily-ring wearers. In-memory DB, synthetic data, local model mocked (no network).
 */
import assert from "node:assert/strict";
import { before, test } from "node:test";
import * as drafts from "../../app/api/ai/drafts/route";
import { LocalLLMProvider } from "../../lib/server/ai/local-llm";
import { AIIntelligenceProvider, composeDraft } from "../../lib/server/ai/provider";
import type { Db } from "../../lib/server/db/client";
import { buildDraft } from "../../lib/server/services/ai";
import { asActor, call, DEMO_USERS, freshDb } from "../helpers";

let db: Db;
const CM = DEMO_USERS.cmHaesol; // primary worker of case_15 (C-0015, ring: vitality ↓ + skin temp ↑)
before(async () => {
  db = await freshDb();
});

test("rule draft for a ring wearer: compares with the usual pattern, explains open signals, says what to check", async () => {
  const r = await call(drafts.POST, { as: CM, body: { kind: "morning_check", caseId: "case_15" } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.engine, "rules");
  assert.deepEqual(r.json.sections.map((s: any) => s.title), ["어제 요약", "평소와 다른 점", "오늘 확인할 일"]);
  assert.match(r.json.text, /활력 지수는 66점으로 평소 \d+점보다 \d+점 낮았습니다/);
  assert.match(r.json.text, /피부 온도 상승\(평소 대비\) 신호가 열려 있습니다/);
  assert.match(r.json.text, /체온이 아니므로 전화로 몸 상태를 확인하세요/);
  // consent covers stress, but the draft never uses the device's stress index
  assert.ok(!r.json.facts.some((f: any) => /스트레스/.test(f.text)));

  const steady = await call(drafts.POST, { as: DEMO_USERS.cmMaru, body: { kind: "morning_check", caseId: "case_16" } });
  assert.equal(steady.status, 200);
  assert.match(steady.json.text, /열린 확인 필요 신호가 없습니다/);
});

test("permissions and kind/target rules are the same as the other case drafts", async () => {
  assert.equal((await call(drafts.POST, { as: DEMO_USERS.cmMaru, body: { kind: "morning_check", caseId: "case_15" } })).status, 404);
  assert.equal((await call(drafts.POST, { as: "usr_gaon_pv2", body: { kind: "morning_check", caseId: "case_15" } })).status, 403);
  assert.equal((await call(drafts.POST, { as: CM, body: { kind: "morning_check", referralId: "ir_2" } })).status, 400);
});

test("withdrawn wearable consent → the draft carries no wearable numbers", async () => {
  await db.query(`UPDATE wearable_consents SET status = 'withdrawn', withdrawn_at = now() WHERE case_id = 'case_17'`);
  const r = await call(drafts.POST, { as: CM, body: { kind: "morning_check", caseId: "case_17" } });
  assert.equal(r.status, 200);
  assert.equal(r.json.facts.length, 1);
  assert.match(r.json.text, /활성 상태의 웨어러블 동의가 없어/);
  assert.ok(!r.json.facts.some((f: any) => /\d/.test(f.text)));
});

test("local model: faithful sentences survive; interpretation and recomputed numbers fall back to the rule sentences", async () => {
  const built = await asActor(db, CM, (tx, actor) => buildDraft(tx, actor, { kind: "morning_check", caseId: "case_15" }));
  const vit = built.facts.find((f) => f.field === "vitality_score")!;
  const skin = built.facts.find((f) => f.field === "skin_temp_dev_c")!;
  const sleep = built.facts.find((f) => f.field === "sleep_minutes")!;
  const sig = built.facts.find((f) => f.sourceType === "wearable_signal")!;
  const diffVit = vit.text.match(/차이 -(\d+)점/)![1];
  const sent: any[] = [];
  const model = {
    sections: [
      { title: "어제 요약", sentences: [
        { text: `어제 활력 지수는 평소보다 ${diffVit}점 낮은 66점이었습니다.`, factIds: [vit.id] }, // faithful
        { text: "수면 시간이 평소보다 약 2시간 짧았습니다.", factIds: [sleep.id] }, // recomputed unit → rejected
        { text: "화력 지수는 66점이었습니다.", factIds: [vit.id] }, // misspelt metric name → rejected
        { text: "반지 착용 시간이 평소보다 길었습니다.", factIds: [built.facts.find((f) => f.field === "wear_minutes")!.id] }, // no usual value → rejected
      ] },
      { title: "평소와 다른 점", sentences: [
        { text: "피부 온도가 올라 발열이 의심됩니다.", factIds: [skin.id, sig.id] }, // interpretation → rejected
        { text: "피부 온도가 평소 대비 +1.3℃였습니다.", factIds: [skin.id] }, // no signal fact cited → rejected in this section
      ] },
      { title: "오늘 확인할 일", sentences: [{ text: "오늘은 연락하지 않아도 됩니다.", factIds: [sig.id] }] }, // rule-only section: ignored
    ],
  };
  const fetchImpl = (async (_u: string, init?: RequestInit) => {
    sent.push(JSON.parse(String(init!.body)));
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(model) } }] }), { status: 200 });
  }) as unknown as typeof fetch;
  const r = await composeDraft({
    provider: new LocalLLMProvider({ baseUrl: "http://127.0.0.1:11434", model: "qwen2.5:7b", fetchImpl }), tenantId: "tn_gaon", kind: "morning_check",
    facts: built.facts, ruleDraft: built.content, dataClass: "synthetic",
  });
  assert.equal(r.engine, "hybrid");
  assert.deepEqual(r.content.sections[0].sentences.map((s) => s.text), [`어제 활력 지수는 평소보다 ${diffVit}점 낮은 66점이었습니다.`]);
  assert.equal(r.rejected.length, 5, r.rejected.join("\n"));
  for (const re of [/근거에 없는 수치 2/, /지표 이름 화력 지수/, /근거에 없는 평소 비교/, /발열/, /필요한 근거\(wearable_signal\)/]) assert.ok(r.rejected.some((x) => re.test(x)), String(re));
  assert.deepEqual(r.content.sections[1], built.content.sections[1], "rejected section keeps the rule sentences");
  assert.deepEqual(r.content.sections[2], built.content.sections[2], "today's guidance always stays the rule wording");
  assert.ok(!(sent[0].messages[1].content as string).split("\n").find((l) => l.startsWith("섹션"))!.includes("오늘 확인할 일"), "rule-only section is not sent to the model");
  // what left Gov: numbers and labels only
  const user = sent[0].messages[1].content as string;
  assert.ok(!/가명|C-0015|합성대상자/.test(user), user);

  const real = await composeDraft({ provider: new LocalLLMProvider({ baseUrl: "http://127.0.0.1:11434", model: "m", fetchImpl }), tenantId: "tn_gaon", kind: "morning_check", facts: built.facts, ruleDraft: built.content, dataClass: "real" });
  assert.equal(real.fallbackReason, "real_data_blocked");
});

test("the AI Intelligence contract v1.1 has no morning_check: refused before any network call", async () => {
  const built = await asActor(db, CM, (tx, actor) => buildDraft(tx, actor, { kind: "morning_check", caseId: "case_15" }));
  let calls = 0;
  const fetchImpl = (async () => (calls++, new Response("{}", { status: 500 }))) as unknown as typeof fetch;
  const r = await composeDraft({ provider: new AIIntelligenceProvider({ baseUrl: "http://127.0.0.1:8810", tokenForTenant: () => "t", fetchImpl }), tenantId: "tn_gaon", kind: "morning_check", facts: built.facts, ruleDraft: built.content, dataClass: "synthetic" });
  assert.equal(r.fallbackReason, "invalid_request");
  assert.equal(calls, 0);
});
