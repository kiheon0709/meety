// 역할 빈칸 담당 확인 (12/10 c03, 백로그 T1-owner-gap-watch-path, 진단 docs/pipeline/cycles/c01/diag-strays.md 4절과 7절).
// watch가 역할 빈칸 후보(roles의 owner_gap)를 내면 team-roles.ts onRoleCandidates가 담당 이름(namesOwner)과 방금 물었는지(recentOwnerGap)만 보고
// 후보를 만든다. 그 일이 정해졌는지(합의나 정하는 말), 앞 줄에 이미 맡은 사람이 있는지는 안 본다. c01 진단 판에서 역할 빈칸이 나선 124줄 가운데
// 121줄이 이 길이었고, 안건을 꺼내는 말(무엇부터 정하자), 혼자 낸 제안, 의견, 물음마다 "누가 맡을까요?"를 물었다.
// 이 파일은 그 길에서 후보를 내보내기 전에 회의 상태(최근 말, 합의 카드, 기록의 담당)로 확인하는 순수 함수와 스위치를 둔다.
//
// 규칙 (ownerCheck)
// - 볼 줄: 이번 말과 그 앞의 사람 말. 맞장구("네", "음")는 세지 않고 사람 말 세 마디가 찰 때까지 거슬러 간다 (미티 말이 되돌아온 것은 뺀다).
//   watch 지시문의 "이번 발화(또는 바로 앞 두 마디)"와 같은 폭이다.
// - 할 일이 나온 줄: 볼 줄 가운데 맞장구가 아닌 줄에서 watch 글과 글자 두 개 겹침이 가장 큰 줄 (같으면 늦은 줄). 겹침이 REL_MIN 밑이면 늦은 정하는 말이나 제안, 그것도 없으면 이번 말.
// - 담당: 할 일이 나온 줄부터 이번 말까지에서 본다.
//   - 센 담당 말(맡을게, 맡아, 담당은, "제가 할 수 있어요"·"제가 금요일까지 보낼게요"처럼 1인칭 주어 뒤 하는 말)은 어느 줄이든 센다.
//   - 약한 담당 말(주어 없는 "할게요", 참석자 이름)과 "-ㄹ게요" 꼴의 스스로 맡는 말은 할 일이 나온 줄이거나, 그 일과 겹치는 줄이거나,
//     맞장구·가리킴말·1인칭·때 말을 빼면 하는 말 하나만 남는 짧은 대답("네, 그건 제가 할게요")일 때만 센다.
//     다른 일에 붙은 말("잠깐 화면 공유할게요", "제가 보기엔")로 참지 않는다. "제가", "우리가"만으로는 담당으로 안 친다.
//   - 다 같이 하는 말("다 같이", "셋이서", "각자"), 담당을 뒤로 미루는 말("다음 회의에 정하자", "아직 정하기엔")은 어느 줄이든 센다.
//   - watch가 댄 기록 가운데 그 일과 겹치는 기록에 담당(owner)이 적혀 있으면 참는다 (team-roles.ts ownerView가 고른다).
//   - 그 줄을 따온 합의 카드에 담당이 적혀 있어도 참는다.
// - 정해짐: 할 일이 나온 줄이 정하는 말(-자, -걸로, -기로, -합시다, 물음 꼴 아님, 안건 꺼내기 아님)이거나, 그 뒤 줄에
//   동의(좋아, 그렇게 해요 등), 할 일이 나온 줄이 제안 꼴이면 짧은 받음(네, 그쵸, 맞아요), 그 일과 겹치거나 받아쓰기로 끊긴 말을 잇는 정하는 말이 있거나,
//   그 줄을 합의 카드가 따왔으면 지나간다.
// - 안 정해졌는데 제안 꼴(-죠, -할까요, -어때요, -면 좋겠어요, -야 돼요 등)이면 다음 사람 말 두 마디를 기다린다 (wait, 맞장구는 안 센다).
//   기다리는 동안 담당 말이 나오면 참고, 동의나 짧은 받음, 그 일과 겹치는 정하는 말이 나오면 그 줄에서 후보를 만든다. 두 마디 안에 안 나오면 참는다.
// - 그 밖(안건 꺼내기, 의견, 물음, 문제 말하기)은 참는다.
// 말꼴은 한국어 말의 일반 꼴로 적는다. 대본(tests/live/scenarios) 줄에서 따온 낱말을 넣지 않는다 (rules.test.ts의 "대본에 없는 말" 보기로 확인한다).
//
// 스위치 MEETY_OWNER_CHECK=off|shadow|on|owner, 기본 off.
// - off: 부르는 자리마다 OWNER_CHECK.mode 하나만 보고 지나간다. 회의 상태를 읽지도 고치지도 않는다.
// - shadow: 지금처럼 후보를 만든다. 옆에서 판정만 내어 회의마다 수를 센다 (ownerTally). 기다림도 그림자로 따라가 풀렸을지 참았을지 센다.
//   표는 회의 객체를 열쇠로 한 WeakMap에 둔다 (Meeting에 칸을 더하지 않으니 snapshot, 되살리기, 저장, 모델 입력에 안 섞인다). 글은 담지 않는다.
//   사건 기록(MEETY_TRAIL=on)이 켜져 있으면 판정마다 kind "owner_check" 사건 하나를 남긴다 (코드와 발화 번호만).
// - on: 판정대로 참거나 기다린다. 참은 것은 roleLog와 사건 기록(MEETY_TRAIL=on)에 까닭 코드로 남는다.
// - owner: 좁은 규칙. 담당 쪽(최근 말, 기록, 합의 카드, 다 같이, 뒤로 미룸)만 보고 참는다. 정해졌는지는 안 본다 (기다림도 없다).
// 합의 카드 길(watchOwnerGap)은 이 확인을 지나지 않는다. 그 길은 needsOwner로 안건의 기대 산출물을 본다.
import { isAcceptance, isAssignment, isBackchannel, isKnowledgeGap, isTentative, isUnfinished, overlap } from "../rules";

// ── 스위치 ─────────────────────────────────────────────
// owner: 좁은 규칙. 담당(최근 말, 기록, 다 같이, 뒤로 미룸)만 보고 정해졌는지는 안 본다 (넓은 규칙이 맞힘을 잃는 자리가 나오면 쓰려고 둔다)
export type OwnerCheckMode = "off" | "shadow" | "on" | "owner";
export function ownerCheckModeOf(raw: string | undefined): OwnerCheckMode {
  const v = raw?.trim().toLowerCase();
  return v === "on" || v === "shadow" || v === "owner" ? v : "off";
}
// 판정대로 참는 값인지 (shadow는 세기만 한다)
export const ownerActs = (mode: OwnerCheckMode) => mode === "on" || mode === "owner";
export const OWNER_CHECK: { mode: OwnerCheckMode } = { mode: ownerCheckModeOf(process.env.MEETY_OWNER_CHECK) };

export const OWNER_LOOK = 3; // 이번 말과 바로 앞 두 마디 (맞장구는 안 센다)
export const OWNER_WAIT = 2; // 제안 꼴이면 동의를 사람 말 이만큼 마디 기다린다 (맞장구는 안 센다)
export const OWNER_WAIT_MAX = 4; // 맞장구까지 합쳐 이만큼 마디가 지나면 더 안 기다린다
export const REL_MIN = 0.2; // watch 글과 이만큼 겹쳐야 그 줄을 할 일이 나온 줄로 본다

// ── 말꼴 ──────────────────────────────────────────────
// 스스로 맡는 "-ㄹ게(요)": 받침 ㄹ인 글자 바로 뒤 "게" + (요, 문장부호, 끝). "할게요", "볼게요", "보낼게요", "챙길게"
// "어떻게", "빠르게"는 받침 ㄹ이 아니라서 안 걸린다. "알게 됐어요"는 뒤에 말이 이어져 안 걸린다
const rieulFinal = (ch: string) => {
  const c = ch.charCodeAt(0);
  return c >= 0xac00 && c <= 0xd7a3 && (c - 0xac00) % 28 === 8;
};
export function selfClaim(text: string): boolean {
  for (const m of text.matchAll(/(.)게(요)?(?=[\s.,!?~…]|$)/g)) {
    if (!rieulFinal(m[1])) continue;
    // "-ㄹ게 아니라", "-ㄹ게 뭐" 같은 이음은 맡는 말이 아니다
    const rest = text.slice((m.index ?? 0) + m[0].length).trimStart();
    if (!m[2] && /^(아니|뭐|있|없|되|돼|됐|된|될)/.test(rest)) continue;
    return true;
  }
  // 1인칭 소유로 맡음: "내 몫이야", "제 담당이에요"
  return /(^|[^가-힣])(제|내)\s*(거|꺼|걸로|것으로|담당|몫)(예요|에요|이에요|요|니까|로|이야|이니까)?(?=[\s.,!?~]|$)/.test(text);
}
// 다 같이 하는 일 (모두가 맡음): "다 같이", "다 모여서", "셋이서", "둘이 같이", "3명이서", "모두 모여", "각자", "전원 모여서".
// 수 말은 낱말 첫머리에서만 (앞 글자에 붙은 "…넷이"는 아님)
// "다들"은 시키는 말("다들 아홉 시까지 로비")일 때만이다. 의견을 묻는 말("다들 괜찮죠?", "다들 어때요")은 아니다
export const TOGETHER =
  /다\s*같이|다\s*모여|(^|[^가-힣])(둘|셋|넷|다섯|여섯|일곱)이(서|서도)?(?=[\s.,!?~]|$)|\d+\s*명이서|모두\s*(같이|모여|다)|각자|전원\s*(모여|같이)|다들(?![^.?!？]*([?？]|괜찮|어때|어떻|어떨|생각|의견|동의|좋아|알겠))/;
// 담당을 뒤로 미룸: 다음·나중에 정함, 끝나고 다시 나눔, 지금·아직 정하기엔 이름, 미룸, 보류
export const DEFERRED =
  /(다음|나중)\s*(회의|번|시간|주\s*회의)?\s*에\s*(서\s*)?(다시\s*)?(정하|나누|얘기|논의)|(끝나고|끝난\s*(뒤|다음)에?|이따가?)\s*(다시\s*)?(정하|나누)|(지금|아직|당장)\s*정하(긴|기엔|기는|기에는)|다시\s*(나누|정하)자|미루(자|기로|고|죠)|미뤄|보류/;
// 안건 꺼내기와 "정하자"류(정하는 일을 정하는 말): 할 일이 아니다
const META_VERB =
  /(정하|얘기하|이야기하|논의하|던져\s*보|생각해\s*보|골라\s*보|고르)(자|죠|ㅂ시다|합시다)(?=[\s.,!?~]|$)|(하나씩|하나하나|차례로|순서대로)\s*(짚어\s*|훑어\s*|정리해\s*)?(보|짚|정리하)(자|죠)|부터\s*(보|하)자|얘기\s*(좀\s*)?(할게|해요|하죠)|얘기로\s*넘어|(으?로|다음으?로)\s*넘어가|넘어가면/;
// "오늘은/먼저/일단/우선 … 하자"는 사이에 목적어·기한·방법(을/를, 까지, -로)이 없을 때만 안건 꺼내기다 ("일단 A안으로 하자", "먼저 금요일까지 초안 써 보자"는 정하는 말)
const SCOPE_HEAD = /(오늘은|먼저|일단|우선)\s([^.?!]*?)(정리하|보|하)자(?=[\s.,!?~]|$)/;
const SCOPE_OBJECT = /까지|로(?=\s|$)|[가-힣][을를](?=\s|$)/;
const META_SCOPE = /남은\s*(일|것|거)|(^|[.,]\s*)(어\s*)?(자[,\s]*)?(그럼\s*)?(이제\s*)?(그리고\s*)?(다음은|다음\s*[,.]|다음\s*안건|그\s*다음(?!\s*주))/;
export function agendaTalk(text: string): boolean {
  if (META_VERB.test(text) || META_SCOPE.test(text)) return true;
  const m = SCOPE_HEAD.exec(text);
  return !!m && !SCOPE_OBJECT.test(m[2]);
}
// 회의를 닫는 말(여기까지, 마치자, 수고)은 앞 안을 받는 말로도, 정하는 말로도 안 친다
const CLOSING = /여기까지|마칠게|마치자|끝낼게|수고/;
// 정하는 말: "-자"(이름씨 "-자"는 뺀다), "-걸로", "-기로"(지난 일 "-기로 했었지"는 뺀다), "-합시다"
const NOUN_JA = /(담당|사용|참가|관리|개발|후보|기획|발표|참석|신청|운영|작성|학|기|독|저|환|투|의|상|피|모|과|감|왕|남|여|부|글|숫|액|제|팀원)자$/;
// 뒤에 말이 이어지면("보내자 오늘 안에", 받아쓰기는 마침표가 없다) 흔한 움직씨 줄기 끝 글자일 때만 친다 ("충전 단자 확인", "응모자 명단"은 아님)
const VERB_TAIL = /[하가두보쓰찍넣빼받잡내기들리이추꾸우르루치]$/;
function hortative(text: string): boolean {
  for (const m of text.matchAll(/([가-힣]+)자(?=([.,!?~…]|$)|\s)/g)) {
    if (NOUN_JA.test(`${m[1]}자`)) continue;
    if (m[2] === undefined && !VERB_TAIL.test(m[1])) continue;
    return true;
  }
  return false;
}
// 회의를 닫는 문장(여기까지, 마치자, 수고 같은 말이 든 문장)은 떼고 본다
const withoutClosing = (text: string) =>
  text
    .split(/(?<=[.!?])\s+/)
    .filter((x) => !CLOSING.test(x))
    .join(" ");
export function decides(raw: string): boolean {
  const text = withoutClosing(raw);
  if (!text.trim() || isTentative(text) || agendaTalk(text)) return false;
  if (/기로\s*(했었|했잖|한\s*거\s*아니)/.test(text)) return false;
  return hortative(text) || /걸로|기로|합시다/.test(text);
}
// 동의: 정하는 쪽으로 받는 말. "네", "맞아요"만으로는 안 친다 (맞장구, 사실 맞장구). 제안 뒤의 짧은 받음은 acks가 본다
const AGREE = /좋아|좋습니다|좋네요|좋죠|그렇게\s*(하|해|가)|그걸로|그러자|찬성|동의|오케이|콜|그래(?![서도야])|낫겠|그게\s*(나아|좋)|넵|알겠/;
export function agrees(text: string): boolean {
  return AGREE.test(text) && isAcceptance(text) && !/[?？]\s*$/.test(text) && !CLOSING.test(text);
}
// 제안 뒤의 짧은 받음: "네.", "그쵸, 토요일 괜찮아요.", "맞아요". 제안 꼴 바로 뒤에서만 동의로 친다.
// 맞서는 말, 미루는 말, 주제를 넘기는 말이 붙으면 받음이 아니다
const ACK_HEAD = /^(네+|넵|예|응|그쵸|그죠|그렇죠|맞아요?|맞습니다|그래요|좋아요|오케이|오키|괜찮아요|괜찮을\s*것\s*같아요)(?=[\s,.!~…]|$)/;
const ACK_NOT = /아니|말고|대신|근데|그런데|글쎄|별로|안\s*(돼|되)|못|어렵|걱정|잠깐|그건\s*그렇고|그렇고요|넘어가|다음|[?？]/;
// 받음 뒤에 말이 더 붙으면("맞아요. 작년에도 비가 왔었어요") 그 말이 받는 말(괜찮아요, 좋아요)이거나 그 일과 겹칠 때만 받음이다 (사실 맞장구는 아님)
export function acks(text: string, task?: string): boolean {
  const t = text.trim();
  if (!ACK_HEAD.test(t) || ACK_NOT.test(t) || CLOSING.test(t)) return false;
  const rest = t.replace(ACK_HEAD, "").replace(/^[\s,.!~…]+/, "").trim();
  const words = rest.split(/\s+/).filter(Boolean);
  return words.length <= 1 || /괜찮|좋|그렇게|그걸로|그날|그때/.test(rest) || (!!task && relates(task, rest));
}
// 제안 꼴: 혼자 낸 안 ("-죠", "-할까요", "-어때요", "-면 좋겠어요", "-면 돼요"), 해야 하는 일 ("-야 돼요", "-야 해요", "-야겠어요").
// 기억이 안 나 찾아봐야 하는 말("찾아 봐야", "확인해 봐야")은 리서치 쪽이라 뺀다
const PROPOSAL = /죠(?=[\s.,!?~…]|$)|까요|어때|어떨|면\s*(돼|되|좋겠|좋을)|좋겠어|하는\s*게\s*(좋|낫)|합시다|걸로|기로/;
const MUST = /[가-힣]야\s*(돼|되|해|하|겠|할|한다|된다)/;
export function proposes(text: string): boolean {
  return (PROPOSAL.test(text) || hortative(text) || (MUST.test(text) && !isKnowledgeGap(text) && !isTentative(text))) && !agendaTalk(text);
}

// ── 판정 ─────────────────────────────────────────────
export interface OwnerLine {
  id: number;
  text: string;
}
export interface OwnerView {
  lines: readonly OwnerLine[]; // 이번 말까지의 사람 말 (미티 말이 되돌아온 것은 뺀다), 오래된 것부터. 끝이 이번 말. 볼 줄은 ownerLook이 고른다
  task: string; // watch가 적은 할 일 글
  participants: readonly string[];
  cards: readonly { text: string; quotes: readonly string[] }[]; // 합의 카드 (제목과 내용, 따온 말)
  recordOwners: readonly string[]; // watch가 댄 기록 id 가운데 그 일과 겹치고 담당이 적힌 것의 담당
}
export type OwnerCode = "agreed" | "owner_named" | "claimed" | "together" | "deferred" | "recorded" | "not_agreed" | "proposal";
export interface OwnerVerdict {
  act: "pass" | "hold" | "wait";
  code: OwnerCode;
  taskId: number; // 할 일이 나온 줄
  at?: number; // 그 판정을 낸 줄 (담당·동의가 나온 줄)
}
// watch 글의 메모 꼬리("담당자 정하기", "누가 언제 맡을지 정해지지 않음")를 떼어 겹침을 줄에 견준다
export function taskCore(task: string): string {
  return task
    .replace(/누가|언제|어떻게|맡을|맡길|담당자?|정하기|정해야|정할|정해지지|않음|않았|없다|없음|아직|사람|날짜와?|기한과?|시점|일정|필요|확정|여부/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
// 볼 줄: 끝(이번 말)에서 거슬러 맞장구가 아닌 말 OWNER_LOOK 마디가 찰 때까지 (사이의 맞장구는 같이 담는다)
export function ownerLook(lines: readonly OwnerLine[]): OwnerLine[] {
  const out: OwnerLine[] = [];
  let n = 0;
  for (let i = lines.length - 1; i >= 0 && n < OWNER_LOOK; i--) {
    out.unshift(lines[i]);
    if (!isBackchannel(lines[i].text)) n++;
  }
  return out;
}
// 겹치는 줄이 없으면(watch가 말을 바꿔 적음) 볼 줄 가운데 늦은 정하는 말이나 제안, 그것도 없으면 맞장구가 아닌 늦은 줄, 그것도 없으면 이번 말
export function taskLine(lines: readonly OwnerLine[], task: string): OwnerLine {
  const core = taskCore(task) || task;
  const said = lines.filter((l) => !isBackchannel(l.text));
  const pool = said.length ? said : lines;
  let best = pool[pool.length - 1];
  let bestRel = -1;
  for (const l of pool) {
    const rel = overlap(core, l.text);
    if (rel >= bestRel) {
      best = l;
      bestRel = rel;
    }
  }
  if (bestRel >= REL_MIN) return best;
  return [...pool].reverse().find((l) => decides(l.text) || proposes(l.text)) ?? pool[pool.length - 1];
}
export function relates(task: string, text: string): boolean {
  return overlap(taskCore(task) || task, text) >= REL_MIN;
}
// watch가 댄 기록 가운데 담당을 셀 것: 끝나지 않았고, 제목이나 내용이 그 일과 겹치는 기록의 담당 (이웃 기록이나 위 기록의 담당으로 참지 않는다)
export function recordOwnersFor(task: string, records: readonly ({ owner?: string; status: string; title: string; body: string } | undefined)[]): string[] {
  return records.flatMap((n) => (n?.owner && !/done|완료|cancel|취소/.test(n.status) && (relates(task, n.title) || relates(task, n.body)) ? [n.owner] : []));
}
// 지금 코드(team-roles.ts namesOwner)와 같은 거름: 담당 말(isAssignment, "제가"만 있어도) 또는 참석자 이름. 증거 코드가 지금 길을 흉내 낼 때 쓴다
export function namesOwnerIn(text: string, participants: readonly string[]): boolean {
  return isAssignment(text) || participants.some((p) => p.length >= 2 && text.includes(p));
}
// 담당 말 (확인용). "제가 보기엔", "우리가 늦으면"은 아니다
// - 센 말: 맡는 움직씨, 또는 1인칭 주어 뒤 한 낱말 안에 하는 말 ("제가 할 수 있어요", "제가 금요일까지 보낼게요"). 어느 줄이든 담당으로 센다
// - 약한 말: 주어 없는 "할게요", "하겠습니다", "해 볼게", 참석자 이름. 다른 일에 붙기 쉬워 그 일에 대한 말일 때만 센다 (ownerSignAbout)
const OWNER_STRONG =
  /맡을게|맡겠|맡아|담당할|담당은|(제가|내가|저희가|우리가)\s*([^\s.,!?]+\s+)?(할|하죠|해요|해\s*(놓|둘|볼|올|줄)|하면|맡|챙기|챙길|가져|준비|만들|정리|보낼|보내|쓸|써\s*(올|놓|둘)|올릴|올려|낼|연락|알아보|찾아\s*볼|예약)/;
const OWNER_WEAK = /할게요|할게|하겠습니다|해\s*볼게/;
const namesIn = (text: string, participants: readonly string[]) => participants.some((p) => p.length >= 2 && text.includes(p));
// 1인칭 주어와 "-ㄹ게요"가 한 줄에 같이 ("제가 신청하면서 물어볼게요"), 또는 참석자에게 맡기는 말 ("그건 지민이한테 부탁할게", "민수 씨가 해 줘요")
const FIRST_PERSON = /(^|[^가-힣])(제가|내가|저희가|저도|나도)(?=[\s.,!?~]|$)/;
const ASK_VERB = /부탁|해\s*(줘|주|줄)|맡|시키|할래|하면\s*(돼|되|좋)|해요|하죠|할게|봐\s*줘|봐\s*주/;
function assignsTo(text: string, participants: readonly string[]): boolean {
  if (!ASK_VERB.test(text)) return false;
  return participants.some((p) => {
    if (p.length < 2) return false;
    const at = text.indexOf(p);
    return at >= 0 && /^(이?한테|에게|이?가|씨가|씨한테|님이|님께|님한테)/.test(text.slice(at + p.length));
  });
}
// 1인칭 주어 뒤 한 낱말 안에 이미 하고 있거나 해 둔 말 ("제가 만들어 놨는데", "제가 하고 있어요", "내가 정리해 뒀어")
const FIRST_DONE = /(^|[^가-힣])(제가|내가|저희가)\s*([^\s.,!?]+\s+)?[가-힣]*(놨|놓았|뒀|두었|하고\s*있|하는\s*중)/;
function strongOwner(text: string, participants: readonly string[]): boolean {
  return OWNER_STRONG.test(text) || FIRST_DONE.test(text) || (FIRST_PERSON.test(text) && selfClaim(text)) || assignsTo(text, participants);
}
export function ownerWordIn(text: string, participants: readonly string[]): boolean {
  return strongOwner(text, participants) || OWNER_WEAK.test(text) || namesIn(text, participants);
}
// 한 줄에 담당이 나왔나 (나왔으면 코드). 그 줄이 그 일에 대한 말인지는 안 본다 (ownerSignAbout이 본다)
export function ownerSign(text: string, participants: readonly string[]): OwnerCode | undefined {
  if (ownerWordIn(text, participants)) return "owner_named";
  if (selfClaim(text)) return "claimed";
  if (TOGETHER.test(text)) return "together";
  if (DEFERRED.test(text)) return "deferred";
  return undefined;
}
// 짧은 대답: 맞장구, 가리킴말, 1인칭, 참석자 이름, 때 말을 빼면 하는 말 하나만 남는 말 ("네, 그건 제가 할게요", "제가 금요일까지 보낼게요")
const BARE_SKIP = /^(네+|넵|예|응|어|아|음|그럼|그러면|좋아요?|오케이|알겠어요|그래요?|그거|그건|그걸|그것|그것도|그거는|이거|이건|이걸|이것도|그쪽|거기|그|제가|내가|저는|저도|저희가|우리가|제|내|저|일단|바로|금방|오늘|내일|모레|이따|이따가|지금|당장|이번|다음|주|주말|주말에|주말까지|.+까지|.+요일에?|.+일에|.+시에|.+시까지)$/;
export function bareReply(text: string, participants: readonly string[]): boolean {
  const words = text.replace(/[,.!?~…]/g, " ").trim().split(/\s+/).filter(Boolean);
  const rest = words.filter((w) => !BARE_SKIP.test(w) && !participants.some((p) => p.length >= 2 && w.startsWith(p)));
  return rest.length <= 1;
}
// 그 일에 대한 담당인가: 센 담당 말, 다 같이, 뒤로 미룸은 어느 줄이든. 약한 담당 말, 참석자 이름, 스스로 맡는 "-ㄹ게요"는 할 일이 나온 줄, 그 일과 겹치는 줄, 짧은 대답일 때만
export function ownerSignAbout(l: OwnerLine, task: string, isTaskLine: boolean, participants: readonly string[]): OwnerCode | undefined {
  if (strongOwner(l.text, participants)) return "owner_named";
  const named = OWNER_WEAK.test(l.text) || namesIn(l.text, participants) ? "owner_named" : selfClaim(l.text) ? "claimed" : undefined;
  if (named && (isTaskLine || relates(task, l.text) || bareReply(l.text, participants))) return named;
  if (TOGETHER.test(l.text)) return "together";
  if (DEFERRED.test(l.text)) return "deferred";
  return undefined;
}
export function ownerCheck(v: OwnerView, opts: { agreement?: boolean } = {}): OwnerVerdict {
  const look = ownerLook(v.lines);
  const u = look[look.length - 1];
  if (!u) return { act: "hold", code: "not_agreed", taskId: 0 };
  const t = taskLine(look, v.task);
  const span = look.filter((l) => l.id >= t.id);
  if (v.recordOwners.length) return { act: "hold", code: "recorded", taskId: t.id };
  const cards = v.cards.filter((c) => c.quotes.some((q) => span.some((l) => l.text === q)));
  if (cards.some((c) => ownerWordIn(c.text, v.participants))) return { act: "hold", code: "owner_named", taskId: t.id };
  for (const l of span) {
    const sign = ownerSignAbout(l, v.task, l.id === t.id, v.participants);
    if (sign) return { act: "hold", code: sign, taskId: t.id, at: l.id };
  }
  if (opts.agreement === false) return { act: "pass", code: "agreed", taskId: t.id };
  if (decides(t.text)) return { act: "pass", code: "agreed", taskId: t.id, at: t.id };
  const offered = proposes(t.text);
  // 무언가를 맡는 말이 붙은 줄(다른 일이라 위에서 안 센 것)은 깨끗한 동의 줄로 안 본다
  const ok = span.find((l, k) => l.id > t.id && !ownerSign(l.text, v.participants) && (agrees(l.text) || (offered && acks(l.text, v.task)) || (decides(l.text) && (relates(v.task, l.text) || (k > 0 && isUnfinished(span[k - 1].text))))));
  if (ok) return { act: "pass", code: "agreed", taskId: t.id, at: ok.id };
  if (cards.length) return { act: "pass", code: "agreed", taskId: t.id };
  if (span.some((l) => proposes(l.text))) return { act: "wait", code: "proposal", taskId: t.id };
  return { act: "hold", code: "not_agreed", taskId: t.id };
}
// 기다리는 후보: 이번 말 뒤에 온 사람 말(오래된 것부터)을 보고 풀지, 참을지, 더 기다릴지
export type OwnerWaitResult = { act: "release"; code: "agreed"; at: number } | { act: "hold"; code: OwnerCode; at?: number } | { act: "wait"; code: "proposal" };
// 정하는 말은 기다리던 일과 겹치거나 받아쓰기로 끊긴 앞말을 이을 때만 푼다 (다른 일을 정한 말로 풀지 않는다). 동의와 짧은 받음은 짧아서 겹침을 안 본다.
// 맞장구("음", "네" 가운데 받음이 아닌 것)는 기다리는 마디로 안 센다
export function ownerWaitStep(after: readonly OwnerLine[], participants: readonly string[], task: string): OwnerWaitResult {
  let said = 0;
  let seen = 0;
  for (const l of after) {
    if (said >= OWNER_WAIT || seen >= OWNER_WAIT_MAX) break;
    seen++;
    const sign = ownerSignAbout(l, task, false, participants);
    if (sign) return { act: "hold", code: sign, at: l.id };
    const prev = after[seen - 2];
    // 무언가를 맡는 말이 붙은 줄(다른 일이라 위에서 안 센 것)에서는 풀지 않는다
    if (!ownerSign(l.text, participants) && (agrees(l.text) || acks(l.text, task) || (decides(l.text) && (relates(task, l.text) || (!!prev && isUnfinished(prev.text)))))) return { act: "release", code: "agreed", at: l.id };
    if (!isBackchannel(l.text)) said++;
  }
  return said >= OWNER_WAIT || seen >= OWNER_WAIT_MAX ? { act: "hold", code: "not_agreed" } : { act: "wait", code: "proposal" };
}

// ── 그림자 표 (회의마다) ──────────────────────────────
export interface OwnerTally {
  seen: number; // 확인을 지난 watch 길 후보 수 (담당 이름·방금 물음으로 이미 거른 것은 안 센다)
  pass: number;
  hold: Partial<Record<OwnerCode, number>>;
  wait: number;
  released: number; // 기다리다 동의가 나와 풀림 (on이면 그 줄에서 후보를 만듦)
  waitHeld: Partial<Record<OwnerCode, number>>; // 기다리다 참음
  waitEnded: number; // 기다리는 동안 회의가 끝남
  log: { uttId: number; act: string; code: OwnerCode; at?: number }[]; // 판정 차례 (상한 OWNER_LOG_MAX)
}
export const OWNER_LOG_MAX = 500;
const tallies = new WeakMap<object, OwnerTally>();
export function ownerTally(m: object): OwnerTally {
  let t = tallies.get(m);
  if (!t) tallies.set(m, (t = { seen: 0, pass: 0, hold: {}, wait: 0, released: 0, waitHeld: {}, waitEnded: 0, log: [] }));
  return t;
}
export function countVerdict(m: object, uttId: number, v: OwnerVerdict) {
  const t = ownerTally(m);
  t.seen++;
  if (v.act === "pass") t.pass++;
  else if (v.act === "wait") t.wait++;
  else t.hold[v.code] = (t.hold[v.code] ?? 0) + 1;
  if (t.log.length < OWNER_LOG_MAX) t.log.push({ uttId, act: v.act, code: v.code, ...(v.at !== undefined ? { at: v.at } : {}) });
}
export function countWait(m: object, uttId: number, r: { act: "release" | "hold"; code: OwnerCode; at?: number }) {
  const t = ownerTally(m);
  if (r.act === "release") t.released++;
  else t.waitHeld[r.code] = (t.waitHeld[r.code] ?? 0) + 1;
  if (t.log.length < OWNER_LOG_MAX) t.log.push({ uttId, act: r.act === "release" ? "release" : "wait_hold", code: r.code, ...(r.at !== undefined ? { at: r.at } : {}) });
}
export function countWaitEnded(m: object, uttId: number) {
  const t = ownerTally(m);
  t.waitEnded++;
  if (t.log.length < OWNER_LOG_MAX) t.log.push({ uttId, act: "wait_ended", code: "proposal" });
}

// 기다리는 후보 (on이면 진짜 후보로 풀 것, shadow면 세기만 할 것). 회의 객체 열쇠 WeakMap
export interface OwnerWait {
  uttId: number;
  text: string;
  ids: string[];
  shadow: boolean;
}
const waits = new WeakMap<object, OwnerWait[]>();
export function ownerWaits(m: object): OwnerWait[] {
  let w = waits.get(m);
  if (!w) waits.set(m, (w = []));
  return w;
}
export function hasOwnerWaits(m: object): boolean {
  return !!waits.get(m)?.length;
}
