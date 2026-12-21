"use client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { appendTranscript, dictationErrorText, speechRecognitionCtor } from "@/lib/voice/dictation";

/** 브라우저 음성 인식에서 쓰는 부분만. (TypeScript 기본 DOM 타입에 없는 브라우저가 있어 직접 적는다.) */
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};

const noSubscribe = () => () => {};

/**
 * 🎙 말로 입력 — 받아쓴 글자를 입력 칸 뒤에 초안으로 붙인다. 저장은 하지 않는다.
 * 시연 단계: 브라우저 음성 인식(Web Speech API)을 쓴다. 실제 서비스에서는 기기 안 인식으로 바꾼다(문서 참고).
 */
export function VoiceDictation({ value, onChange, maxLength, targetId }: { value: string; onChange: (text: string) => void; maxLength: number; targetId: string }) {
  // 서버 렌더에서는 null(아무것도 안 그림), 브라우저에서는 지원 여부.
  const supported = useSyncExternalStore(noSubscribe, () => speechRecognitionCtor<Recognition>(window as never) !== null, () => null);
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const rec = useRef<Recognition | null>(null);
  const latest = useRef(value);

  useEffect(() => {
    latest.current = value;
  }, [value]);
  useEffect(() => () => rec.current?.abort(), []);

  const start = () => {
    const Ctor = speechRecognitionCtor<Recognition>(window as never);
    if (!Ctor) return;
    const r = new Ctor();
    r.lang = "ko-KR";
    r.continuous = true;
    r.interimResults = true;
    r.onresult = (e) => {
      let pending = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) {
          const out = appendTranscript(latest.current, res[0].transcript, maxLength);
          latest.current = out.text;
          onChange(out.text);
          if (out.clipped) setMsg(`${maxLength}자를 넘어 뒷부분이 잘렸습니다.`);
        } else pending += res[0].transcript;
      }
      setInterim(pending);
    };
    r.onerror = (e) => {
      const t = dictationErrorText(e.error);
      if (t) setMsg(t);
    };
    r.onend = () => {
      setListening(false);
      setInterim("");
      rec.current = null;
    };
    setMsg(null);
    try {
      r.start();
      rec.current = r;
      setListening(true);
    } catch {
      setMsg(dictationErrorText("unknown"));
    }
  };

  if (supported === null) return null;
  if (!supported) return <p className="voice-note">이 브라우저는 음성 입력을 지원하지 않습니다. (Chrome·Edge·Safari에서 사용할 수 있습니다)</p>;
  return (
    <div className="voice">
      <button type="button" className={`voice-btn${listening ? " on" : ""}`} aria-controls={targetId} aria-pressed={listening}
        onClick={() => (listening ? rec.current?.stop() : start())} data-testid={`voice-${targetId}`}>
        {listening ? "■ 멈추기" : "🎙 말로 입력"}
      </button>
      <span className="voice-state" role="status" aria-live="polite">
        {listening ? (interim ? `듣는 중… ${interim}` : "듣는 중… 말씀하세요") : msg ?? "받아쓴 내용은 칸에 초안으로 들어갑니다. 확인 후 저장하세요."}
      </span>
      <p className="voice-note">시연용: 브라우저 음성 인식을 써서 음성이 브라우저 제공 업체 서버로 전송될 수 있습니다. 실제 이름·주소 등 개인정보는 말하지 마세요. 음성은 늘곁에 저장되지 않습니다.</p>
    </div>
  );
}
