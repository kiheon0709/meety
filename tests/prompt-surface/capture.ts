// 프롬프트 표면 받아 적기 칸. src를 하나도 가져오지 않는다.
// 시험 파일의 vi.mock(라우터)이 runChain 앞에서 여기에 적고, harness.ts가 읽는다. 둘이 서로를 가져오면 고리가 생겨서 따로 둔다.

// runChain이 받은 입력 하나. llm.ts call이 방어 겹(guardInput)을 씌운 뒤이고, 회사 연결부로 나가기 직전이다
export interface RunCapture {
  role: string; // ModelRole
  input: Record<string, unknown>; // CallInput (system, user, schema, strict, maxTokens, route, choice, timeoutMs, maxRetries, webSearch, onText, allowTruncated)
  chain: string[]; // 그때 쓸 수 있던 모델 id (시험 환경에서는 Anthropic 키만 있어서 haiku, sonnet 등만 남는다)
  label: string | null; // 시험이 직접 부른 함수 이름 (회의 뒤 정리처럼 지시문 상수를 밖에서 못 읽는 호출)
}

// sent: 회사 연결부(가짜 흐름)가 실제로 받은 구조화 출력 JSON 스키마(StreamReq.structured.jsonSchema). strict 호출의 schema 블록이 보내는 것과 같은지 볼 때만 쓴다
// acts: 미티가 회의에 낸 것 ("hand_raise:owner_gap"처럼 이벤트 종류와 역할). 역할이 실제로 돌았는지 볼 때만 쓰고 스냅숏에는 안 넣는다
export const CAPTURE: { on: boolean; runs: RunCapture[]; label: string | null; acts: string[]; sent: string[] } = { on: false, runs: [], label: null, acts: [], sent: [] };

export function noteRun(role: string, chain: { id: string }[], input: Record<string, unknown>): void {
  if (!CAPTURE.on) return;
  CAPTURE.runs.push({ role, input, chain: chain.map((s) => s.id), label: CAPTURE.label });
}
