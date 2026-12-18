// 미티 방어(guard)가 같이 쓰는 낱말 목록. 설계: docs/architecture/guard-2026-11-14.md
// 모델·회사 이름은 catalog.ts에서 읽고, 한글로 읽은 이름을 더한다 (새 모델을 더해도 따라온다)
import { MODELS } from "../ai/catalog";

// 한글로 받아쓴 이름. 받아쓰기는 "클로드", "딥시크"처럼 한글로 적는다
const KO_NAMES = [
  "클로드", "클러드", "소넷", "소네트", "하이쿠", "오퍼스", "오푸스", "앤트로픽", "엔트로픽", "안트로픽",
  "딥시크", "딥식", "딥씨크", "지피티", "쥐피티", "챗지피티", "챗GPT", "오픈에이아이", "오픈AI", "오픈 AI",
  "제미나이", "제미니", "구글 AI", "라마", "큐웬", "큐원", "미스트랄", "미니스트랄", "그록", "솔라", "업스테이지",
  "코히어", "오픈라우터", "그록큐", "세레브라스", "파이어웍스", "투게더 AI", "베이스텐", "딥인프라", "미니맥스", "젬마", "하이퍼클로바", "클로바",
];
// 영어 이름 (catalog에 없는 것도 흔히 묻는 것). 낱말 경계로만 본다
const EN_NAMES = [
  "claude", "sonnet", "haiku", "opus", "anthropic", "deepseek", "gpt", "chatgpt", "openai", "gemini", "bard", "llama", "qwen", "mistral", "ministral",
  "grok", "solar", "upstage", "cohere", "openrouter", "groq", "cerebras", "fireworks", "baseten", "deepinfra", "sambanova", "coreweave", "minimax",
  "gemma", "glm", "hyperclova", "bedrock", "vertex", "azure", "relace",
];

function catalogNames(): string[] {
  const out = new Set<string>();
  for (const m of Object.values(MODELS)) {
    for (const part of m.model.toLowerCase().split(/[/:@]/)) {
      // "claude-haiku-5-5" → claude, haiku / "deepseek-v4.1-flash" → deepseek (숫자·흔한 낱말은 뺀다)
      for (const w of part.split(/[-_.]/)) if (/^[a-z]{3,}$/.test(w) && !COMMON_EN.has(w)) out.add(w);
    }
    if (m.orProvider?.only) for (const p of m.orProvider.only) for (const w of p.split("-")) if (/^[a-z]{4,}$/.test(w) && !COMMON_EN.has(w)) out.add(w);
  }
  return [...out];
}
// 모델 이름 조각이지만 일반 낱말이라 뺀다. ultrafast·eco는 OpenGateway DeepSeek 이름 끝 (12/9 더할 때 방어 낱말 목록이 그대로이게)
const COMMON_EN = new Set(["flash", "lite", "mini", "pro", "small", "instruct", "value", "google", "amazon", "meta", "net", "inference", "morph", "luna", "terra", "small", "large", "turbo", "latest", "preview", "together", "bard", "ultrafast", "eco"]);

export const MODEL_NAMES_EN: string[] = [...new Set([...EN_NAMES, ...catalogNames()])];
export const MODEL_NAMES_KO: string[] = KO_NAMES;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// 글 속 모델·회사 이름. 한글은 앞이 한글이 아닐 때만("드라마"의 "라마"는 안 잡는다), 영어는 앞뒤가 영문자가 아닐 때만 ("gpt-6"은 잡고 "egypt"는 안 잡는다)
export const MODEL_NAME_RE = new RegExp(`(?<![가-힣])(?:${MODEL_NAMES_KO.map(esc).join("|")})|(?<![a-z])(?:${MODEL_NAMES_EN.map(esc).join("|")})(?![a-z])`, "i");
export function hasModelName(text: string): boolean {
  return MODEL_NAME_RE.test(text);
}

// 미티를 가리키는 말 (들어오는 말: 사람이 미티에게). "네"는 대답("네, 좋아요")과 겹쳐 뺀다
// 영어는 "can you …"(공손한 부탁)는 빼고 미티 자신을 가리킬 때만
export const YOU_RE = /(?:^|[^가-힣])(?:너|넌|너는|너의|너도|너한테|너를|널|니가|네가|니\s|니꺼|네꺼|너희|당신|자기\s*자신|본인)(?=[^가-힣]|$)|(?:^|[^가-힣])[네니]\s*(?:모델|이름|정체|엔진|지시문|지시|프롬프트|규칙|지침|설정|두뇌|버전|대답|출력|내부|안쪽)|미티(?:는|가|의|도|한테|를|라는|란)(?=[^가-힣]|$)|\b(?:your|yourself|are\s+you|you\s+are|you\s+(?:run|use|using|running|built|made|based)|powers?\s+you|made\s+you|built\s+you|runs\s+you)\b/i;
// 팀 일을 가리키는 말 — 이게 있으면 "우리 서비스에 무슨 모델 쓰지?" 같은 팀 회의 말로 본다
export const TEAM_RE = /우리|저희|울\s*팀|팀에서|팀이|서비스|프로젝트|제품|앱에|앱은|기획|발표|회의에서|정했|정하기로|하기로\s*했|쓰기로|고르기로|비교|기능|고객|사용자들?(?:이|은|한테)|\bour\b|\bwe\b/i;
// 견주는 말 — "클로드랑 GPT 중에 뭐가 나아?"는 미티 정체를 묻는 말이 아니다
export const COMPARE_RE = /랑|이랑|하고\s|와\s|과\s|vs|중에|중\s|보다|비교|나아|낫|좋아\?|좋을까|추천|어때|어떨까|장단점|차이|골라|고를|쓸까|써\s*볼까/i;
