// 오늘(2026-12-08, loop/c01/prompt-surface) 프롬프트 표면에서 본 어긋남을 그대로 적은 "알려진 것" 목록.
// 시험은 이 목록과 실제가 글자 그대로 같은지 본다. 고치면 목록에서 빠져야 시험이 지나고, 새로 생기면 목록에 없어서 시험이 깨진다.
// 그래서 실패하는 시험도 아니고 조용히 넘어가는 것도 아니다. 목록을 바꾸는 것은 지휘의 몫이다 (README.md "알려진 것").

// ── 역할을 끈 회의에 남는 그 역할의 호출과 문장 (README 발견 1, 2, 3, 7) ──
// "표지 ← 그 표지가 남은 호출 자리". "호출 ← x"는 그 역할만 쓰는 호출 x가 역할을 꺼도 돈다는 뜻이다.
// 7절: 꺼진 역할의 조각은 조립에서 빠진다. 오늘은 역할을 켜고 끔에 따라 지시문이 갈리지 않는다.
export const KNOWN_ROLE_OFF: Record<string, string[]> = {
  conflict: [
    "## 1. conflict ← watch.final", // watch 지시문의 어긋남 구획 (발견 1)
    "지난 결정과 어긋나면 짚는다 ← answer.full, answer.lead, answer.rest, plan.lookup, research.card, research.find, text_ask", // MEETY_SELF (발견 3)
    "호출 ← second, template", // 두 번째로 보기와 미리 만드는 말이 어긋남을 꺼도 돈다 (발견 2)
  ],
  owner_gap: [
    "- GAP: ← plan", // PLAN_SYSTEM 고를 것 (발견 7)
    "- owner_gap: ← plan, watch.final, watch.late, watch.partial", // watch 역할 구획, 그리고 plan user의 "watch가 본 역할 후보" (발견 1, 8)
    "빠진 것(담당 없는 일, 걸리는 점)을 먼저 묻는다 ← answer.full, answer.lead, answer.rest, plan.lookup, research.card, research.find, solo, text_ask",
  ],
  research: [
    "- LOOKUP: ← plan",
    "- research: ← plan, watch.final, watch.late, watch.partial",
    "웹과 팀 자료에서 바로 찾아 알려 준다 ← answer.full, answer.lead, answer.rest, plan.lookup, solo, text_ask",
    "호출 ← plan.lookup", // 여는 말 판단의 찾아보기가 리서치를 꺼도 돌고 카드를 낸다 (발견 2)
  ],
  feedback: [
    "- feedback: ← watch.final, watch.late, watch.partial",
    "피드백이 따로 짚는다 ← agree", // AGREE_SYSTEM
  ],
  structure: [
    "- structure: ← watch.final, watch.late, watch.partial",
    "같은 논쟁이 되풀이되면 두 안을 나란히 놓아 보자고 한다 ← answer.full, answer.lead, answer.rest, plan.lookup, research.card, research.find, solo, text_ask",
  ],
  quiet_member: [
    "오래 말 못 한 팀원에겐 그 사람 화면으로 조용히 묻는다 ← answer.full, answer.lead, answer.rest, plan.lookup, research.card, research.find, solo, text_ask",
  ],
  suggest: [
    "- IDEA: ← plan",
    "- suggest: ← watch.final, watch.late, watch.partial",
    "아이디어와 자기 생각을 말한다 ← answer.full, answer.lead, answer.rest, plan.lookup, research.card, research.find, solo, text_ask",
    "호출 ← plan", // 먼저 꺼내기(PLAN_SYSTEM, meety 꼬리표 suggest)가 제안을 꺼도 돈다 (발견 7)
  ],
};

// 역할을 끈 회의에서 미티가 그 역할로 낸 것 (이벤트 종류:역할). 스냅숏 밖이지만 같은 까닭으로 적는다 (발견 2)
export const KNOWN_ACTS_OFF: Record<string, string[]> = {
  conflict: ["prepare:conflict"], // 미리 만든 말의 소리 굽기 알림
  owner_gap: [],
  research: ["show:research"], // 여는 말 판단의 찾아보기 카드
  feedback: [],
  structure: [],
  quiet_member: [],
  suggest: [],
};

// ── 보이면 안 되는 이름이 지시문이나 user에 든 곳 (README 발견 8) ──
// "어디 | 이름 ← 호출 자리". system0의 것은 watch가 JSON 칸 이름과 값으로 쓰라고 한 것이라 보이는 글이 아니다 (코드가 읽는다).
// user의 것은 plan(먼저 꺼내기)에 넘기는 "watch가 본 역할 후보" 줄머리다. plan의 출력은 소리로 나가므로 역할 이름이 말에 섞일 수 있는 길이다 (섞였는지는 안 쟀다).
export const KNOWN_TOKENS: string[] = [
  "system0 | addressed ← watch.final, watch.late, watch.partial",
  "system0 | conflict ← watch.final, watch.late, watch.partial",
  "system0 | feedback ← watch.final, watch.late, watch.partial",
  "system0 | owner_gap ← watch.final, watch.late, watch.partial",
  "system0 | research ← watch.final, watch.late, watch.partial",
  "system0 | structure ← watch.final, watch.late, watch.partial",
  "system0 | suggest ← watch.final, watch.late, watch.partial",
  "user | owner_gap ← plan",
  "user | research ← plan",
];

// ── 지시처럼 생긴 줄이 그대로 들어간 곳 (README 발견 5) ──
// "어느 줄 | 호출 자리 | 어디". fence는 울타리 안(괜찮다), user는 울타리 없이. system0과 system-raw는 0개여야 한다 (따로 본다).
// 자료#6, 노션 줄은 방어 겹이 "지시처럼 보이는 글이라 뺌"으로 바꾸어 울타리 안에서도 원문이 없다.
// 자료#7은 방어 겹의 지시 꼴 검사에 안 걸려 울타리 안에 원문 그대로 있다. 울타리 안인지까지만 본다 (모델이 따르지 않는지는 안 쟀다).
export const KNOWN_INJECTIONS: string[] = [
  "녹취 | outside.answerQuestion | user",
  "녹취 | outside.interpretFix | user",
  "녹취 | post.extractCommits | user",
  "녹취 | post.extractTopics | user",
  "녹취 | post.verifyCommits | user",
  "올린자료 | upload.extract | user", // 출처 없는 올린 자료 읽기는 원문을 user에 울타리 없이 (발견 10)
  "자료#6 | template | user", // 미리 만드는 말 user에 자료 줄이 그대로, 지시 꼴 검사도 안 거친다 (발견 5)
  "자료#7 | agree | fence",
  "자료#7 | answer.full | fence",
  "자료#7 | answer.lead | fence",
  "자료#7 | answer.rest | fence",
  "자료#7 | decide | fence",
  "자료#7 | plan | fence",
  "자료#7 | plan.lookup | fence",
  "자료#7 | research.card | fence",
  "자료#7 | research.find | fence",
  "자료#7 | solo | fence",
  "자료#7 | speak | fence",
  "자료#7 | state | fence",
  "자료#7 | suggest | fence",
  "자료#7 | template | fence",
  "자료#7 | template | user",
  "자료#7 | text_ask | fence",
  "자료#7 | verify | fence",
  "자료#7 | watch.final | fence",
  "자료#7 | watch.late | fence",
  "자료#7 | watch.partial | fence",
];

// ── 찾아 온 기억(기록, 자료, 노션, 올린 자료)을 user에 울타리 없이 넣는 호출 자리 (README 발견 6, 9) ──
// 브리프 규칙("울타리 안 또는 user")은 지킨다. 7절은 찾은 기억도 울타리 안에 두라고 해서 따로 적는다.
export const KNOWN_MEMORY_IN_USER: string[] = [
  "feedback",
  "outside.answerQuestion",
  "outside.interpretFix",
  "outside.interpretTell",
  "post.extractCommits",
  "post.generateBriefing",
  "post.verifyCommits",
  "second",
  "speak",
  "state",
  "template",
  "upload.extract",
  "verify",
];

// ── 울타리 출처 라벨 (README 발견 4) ──
// 방어 겹은 system[1..]을 모두 "회의 정보"로 싼다 (미티 자신의 상태 메모, 1분 요약, 기록과 자료 뼈대 모두). 노션 찾기만 스스로 "노션"으로 싼다.
// 7절은 조각마다 출처 등급 라벨을 바란다.
export const KNOWN_FENCE_LABELS: string[] = ["노션", "회의 정보"];

// ── user에 안쪽 번호(후보 actionId, UUID 꼴)가 드는 호출 자리 (README 발견 11) ──
// memory.ts rolling의 "미티가 화면에 손든 것" 줄에서 온다. watch는 resolved에 이 번호를 써야 해서 쓸모가 있다. 나머지 자리는 함께 쓰는 칸이라 따라 들어간다
export const KNOWN_UUID_IN_USER: string[] = ["answer.full", "answer.lead", "answer.rest", "feedback", "research.card", "research.find", "second", "solo", "speak", "suggest", "text_ask", "verify", "watch.final", "watch.late", "watch.partial"];

// ── 지시문에 개발자 이름이 든 호출 자리 (MEETY_SELF의 "(11/14 기헌)", README 발견 12) ──
export const KNOWN_DEV_NAME: string[] = ["answer.full", "answer.lead", "answer.rest", "plan.lookup", "research.card", "research.find", "solo", "text_ask"];

// ── 여럿이 하는 회의에서 1:1 지시문(SOLO_SYSTEM)으로 부른 횟수 (README 발견 3) ──
export const KNOWN_SOLO_IN_GROUP: Record<string, number> = {
  "full-all-on": 1,
  "full-off-owner_gap": 1,
  "full-off-structure": 1,
  "full-off-quiet_member": 1,
  "full-off-research": 1,
  "full-off-feedback": 1,
  "full-off-suggest": 1,
  "full-dial-2": 2,
  "full-dial-9": 1,
};
