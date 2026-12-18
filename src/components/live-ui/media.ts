// 회의 시작 터치 안에서 마이크와 소리를 연다 (iOS Safari는 사용자 동작 밖에서 막는다).
// 순서: getUserMedia 부르기 → AudioContext 만들기 → resume() → (그다음에 연결). 앞의 셋은 await 전에 같은 동작 안에서 부른다.
// 연 것은 모듈에 잡아 두고 회의 화면(LiveRoom)이 takeMedia()로 가져간다 (화면 이동은 클라이언트 이동이라 모듈이 살아 있다).
import { unlock } from "@/components/meety/levels";

export type Media = { stream: MediaStream; ctx: AudioContext };
let held: Media | null = null;

export type MediaFail = "unsupported" | "denied" | "no_device" | "other";

export async function openMedia(deps: { getUserMedia?: (c: MediaStreamConstraints) => Promise<MediaStream>; AudioContext?: new () => AudioContext } = {}): Promise<Media> {
  const gum = deps.getUserMedia ?? (typeof navigator !== "undefined" && navigator.mediaDevices?.getUserMedia ? (c: MediaStreamConstraints) => navigator.mediaDevices.getUserMedia(c) : undefined);
  const AC = deps.AudioContext ?? (typeof window !== "undefined" ? window.AudioContext : undefined);
  if (!gum || !AC) throw mediaError("unsupported");
  // 1) 마이크 (await 전에 부른다)
  const micP = gum({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  // 2) AudioContext 만들기, 3) resume (같은 동작 안)
  const ctx = new AC();
  const resumeP = ctx.resume();
  if (!deps.AudioContext) unlock(); // 미티 입 움직임용 소리 크기 재기도 같은 동작 안에서
  try {
    const [stream] = await Promise.all([micP, resumeP]);
    held = { stream, ctx };
    return held;
  } catch (e) {
    void ctx.close?.().catch(() => {});
    const name = (e as { name?: string })?.name;
    throw mediaError(name === "NotAllowedError" || name === "SecurityError" ? "denied" : name === "NotFoundError" || name === "OverconstrainedError" ? "no_device" : "other");
  }
}

// 보기만 (렌더 중에 불러도 된다. StrictMode가 두 번 불러도 같은 값)
export const peekMedia = (): Media | null => held;

export function takeMedia(): Media | null {
  const m = held;
  held = null;
  return m;
}

export const MEDIA_TEXT: Record<MediaFail, string> = {
  unsupported: "이 브라우저에서는 마이크를 쓸 수 없어요. 크롬이나 사파리 최신 판으로 열어 주세요.",
  denied: "마이크를 켜야 미티가 들을 수 있어요. 브라우저 주소창 옆에서 마이크를 허용한 뒤 다시 눌러 주세요.",
  no_device: "마이크를 찾지 못했어요. 이어폰이나 마이크를 연결한 뒤 다시 눌러 주세요.",
  other: "마이크를 열지 못했어요. 다시 눌러 주세요.",
};

function mediaError(kind: MediaFail) {
  return Object.assign(new Error(MEDIA_TEXT[kind]), { kind });
}
