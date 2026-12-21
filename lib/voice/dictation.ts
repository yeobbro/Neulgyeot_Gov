/**
 * 음성 받아쓰기(1단계) — DOM이 없는 순수 함수만 둔다. 화면 부분은 components/client/VoiceDictation.tsx.
 *
 * 원칙: 받아쓴 글자는 입력 칸에 "초안"으로만 들어간다. 저장은 직원이 기존 저장 버튼으로 한다.
 * 음성은 앱 서버로 보내지도, 저장하지도 않는다. (브라우저 음성 인식은 브라우저 제공 업체 서버를 쓸 수 있다.)
 */

export type AppendResult = { text: string; clipped: boolean };

/** 받아쓴 문장을 기존 내용 뒤에 붙인다. 앞뒤 공백을 정리하고 maxLength를 넘으면 자른다. */
export function appendTranscript(current: string, transcript: string, maxLength: number): AppendResult {
  const piece = transcript.replace(/\s+/g, " ").trim();
  if (!piece) return { text: current, clipped: false };
  const base = current.replace(/\s+$/, "");
  const joined = base ? `${base} ${piece}` : piece;
  if (joined.length <= maxLength) return { text: joined, clipped: false };
  return { text: joined.slice(0, maxLength), clipped: true };
}

/** 브라우저 음성 인식 오류 코드 → 직원에게 보여 줄 문장. */
export function dictationErrorText(code: string): string {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
      return "마이크 사용이 허용되지 않았습니다. 브라우저 주소창의 마이크 권한을 확인해 주세요.";
    case "audio-capture":
      return "마이크를 찾지 못했습니다.";
    case "network":
      return "음성 인식 서버에 연결하지 못했습니다. 직접 입력해 주세요.";
    case "no-speech":
      return "말소리가 들리지 않았습니다. 다시 눌러 말해 주세요.";
    case "aborted":
      return "";
    default:
      return "음성 입력이 중단되었습니다. 직접 입력해 주세요.";
  }
}

type SpeechCtorHost = { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown };

/** 이 브라우저가 음성 인식을 지원하면 생성자를, 아니면 null을 돌려준다. */
export function speechRecognitionCtor<T>(host: SpeechCtorHost | undefined): (new () => T) | null {
  const c = host?.SpeechRecognition ?? host?.webkitSpeechRecognition;
  return typeof c === "function" ? (c as new () => T) : null;
}
