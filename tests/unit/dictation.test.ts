import { test } from "node:test";
import assert from "node:assert/strict";
import { appendTranscript, dictationErrorText, speechRecognitionCtor } from "../../lib/voice/dictation";

test("appendTranscript: puts the first sentence into an empty field, trimmed", () => {
  assert.deepEqual(appendTranscript("", "  식사 배달   완료 ", 500), { text: "식사 배달 완료", clipped: false });
});

test("appendTranscript: adds after existing text with one space", () => {
  assert.deepEqual(appendTranscript("식사 배달 완료  ", "상태 양호", 500), { text: "식사 배달 완료 상태 양호", clipped: false });
});

test("appendTranscript: an empty transcript changes nothing", () => {
  assert.deepEqual(appendTranscript("기존 메모", "   ", 500), { text: "기존 메모", clipped: false });
});

test("appendTranscript: never goes over maxLength and says it clipped", () => {
  const r = appendTranscript("가".repeat(8), "나다라마", 10);
  assert.equal(r.text.length, 10);
  assert.equal(r.clipped, true);
});

test("dictationErrorText: permission and network errors get a Korean message; aborted is silent", () => {
  assert.match(dictationErrorText("not-allowed"), /마이크/);
  assert.match(dictationErrorText("network"), /직접 입력/);
  assert.equal(dictationErrorText("aborted"), "");
  assert.match(dictationErrorText("something-new"), /직접 입력/);
});

test("speechRecognitionCtor: prefers the standard name, falls back to webkit, else null", () => {
  class A {}
  class B {}
  assert.equal(speechRecognitionCtor({ SpeechRecognition: A, webkitSpeechRecognition: B }), A);
  assert.equal(speechRecognitionCtor({ webkitSpeechRecognition: B }), B);
  assert.equal(speechRecognitionCtor({}), null);
  assert.equal(speechRecognitionCtor(undefined), null);
});
