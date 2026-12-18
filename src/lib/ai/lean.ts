// 싼 모델 하네스 스위치 (docs/pipeline/design/lean-models.md 4절, 단계 0).
//   MEETY_LEAN=plan,answer_rest,conflict_speak 처럼 자리 이름을 쉼표로 적는다. 비어 있으면 지금과 글자 하나 안 바뀐다 (3절 원칙 7).
// 켠 자리만 두뇌가 그 호출에 route를 붙이고, 라우터는 routes.ts LEAN_ROUTES의 줄로 보낸다. 지시문과 보내는 글은 그대로다.
// 단계 0은 줄만 바꾼다. 말 검사, 근거 줄 고르기, 두 계열 표는 아직 없다 (6절, 단계 1~3).
// 프롬프트 표면 시험에서 PIN이다 (켜면 호출이 바뀐다). 문(scripts/gate/run.ts)의 --env 목록에는 아직 없다.
import type { LeanRouteName } from "./types";

// 단계 0에서 줄을 붙인 자리 (두뇌가 route 이름을 붙이는 곳)
//   plan: brain/proactive.ts 먼저 꺼내기 (S1), answer_rest: brain/answer.ts 이어 말하기 (S8), conflict_speak: brain/conflict.ts prepare 대사 (S4)
export const LEAN_SITES = ["plan", "answer_rest", "conflict_speak"] as const satisfies readonly LeanRouteName[];

// 설계에는 있지만 단계 0에서는 줄을 안 붙인 자리. 적어도 무시한다 (leanUnknown이 알려 준다)
//   conflict_verify(S3·S5)는 두 계열 표와 정답 묶음(단계 3) 전에는 옮기지 않는다. lookup(S2), answer_full(S9)는 단계 4
export const LEAN_LATER = ["conflict_verify", "second_look", "lookup", "answer_full"] as const;

const isSite = (x: string): x is LeanRouteName => (LEAN_SITES as readonly string[]).includes(x);
const names = (env: string | undefined) => (env ?? "").split(",").map((x) => x.trim()).filter(Boolean);

// 켠 자리. 부를 때마다 환경 변수를 읽는다 (시험이 켰다 껐다 한다)
export function leanSites(env = process.env.MEETY_LEAN): Set<LeanRouteName> {
  return new Set(names(env).filter(isSite));
}

// 적었지만 단계 0에서 모르는 이름 (스크립트가 알려 주는 데 쓴다. 제품은 조용히 무시한다)
export function leanUnknown(env = process.env.MEETY_LEAN): string[] {
  return names(env).filter((x) => !isSite(x));
}

export function leanOn(site: LeanRouteName, env = process.env.MEETY_LEAN): boolean {
  return leanSites(env).has(site);
}

// 두뇌가 호출 입력에 펼쳐 넣는다: ask(m, "speak", { ..., ...leanRoute("plan") }).
// 꺼져 있으면 빈 객체라 입력 객체의 칸과 차례가 바꾸기 전과 같다 (출력 같음 골든, 프롬프트 표면 스냅숏)
export function leanRoute(site: LeanRouteName): { route?: LeanRouteName } {
  return leanOn(site) ? { route: site } : {};
}
