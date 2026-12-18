# 프롬프트 표면 시험

미티가 모델에 보내는 것을 호출마다 그대로 찍어 커밋해 두고, 다음 변경이 그것을 한 글자라도 바꾸면 알아채는 회귀 방어다.
`docs/pipeline/target.md` 7절(프롬프트 구성), 9절 "프롬프트 표면" 줄, 10절 S0 줄에 맞춰 만들었다.
제품 코드는 하나도 바꾸지 않았다.

## 무엇을 찍나

- 실제 조립 코드가 만든 프롬프트를 **진짜 `guardInput`을 지난 뒤**에 찍는다. 가짜 모델(`setLlm`)은 `guardInput`을 건너뛰므로 쓰지 않는다.
- 받아 적는 자리는 라우터 앞이다. `llm.ts call`은 `meety` 꼬리표를 떼고 `guardInput`을 씌운 뒤 `direct`를 거쳐 `router.runChain`을 부른다. 시험은 `runChain`을 감싸 입력을 적고, 회사 연결부는 가짜 흐름(`setStreamForTest`)으로 바꿔 끼운다. 그래서 아무것도 프로세스 밖으로 나가지 않는다. 돈 드는 호출도 웹도 없다.
- 닫힌 쪽으로 실패한다: 가짜 흐름이 어떤 까닭으로 빠져도 진짜 회사 연결부(`src/lib/ai/anthropic.ts`의 `anthropicStream`, `openai-compat.ts`의 `openaiCompatStream`)는 시험이 바꿔 끼운 막음이라 네트워크로 가지 않고 던진다. 시험 동안 `fetch`도 던지는 것으로 바꿔 둔다. 시험이 둘을 본다: 스냅숏을 찍는 동안 나가려 한 적이 없다, 가짜 흐름을 빼고 `llm.ts call`을 부르면 막음에서 던진다.
- 호출 하나마다 적는 것: system 칸마다의 글(울타리를 친 뒤), user 글, 출력 모양(strict 호출은 라우터가 회사에 보내는 JSON 스키마 그대로이고 시험이 회사 연결부가 받은 것과 견준다. 글로 받는 호출은 스키마를 보내지 않으므로 코드가 받은 글을 읽는 zod 모양을 입력 쪽 JSON 스키마 draft-7로 적는다), maxTokens, 경로 이름(route), 모델 역할, strict, timeoutMs, maxRetries, 웹 검색 도구, 고른 모델, 흘려받기 여부, 잘려도 받기 여부, 그리고 시험 키로 남은 모델 줄.
- 바뀌는 값은 가리지 않고 고정한다.
  - 울타리 끝 표시(`FENCE_TAG`, `randomBytes(4)`)는 `fe0ce7a9`, 지시문 표지(`CANARY`, `randomBytes(5)`)는 `ca0a1e5000`으로 고정한다 (`node:crypto` 고정).
  - 시계는 가짜 타이머로 2026-11-20T01:00:00Z에서 시작한다. `Math.random`은 씨앗 7의 mulberry32, `crypto.randomUUID`는 1부터 세는 번호다.
  - 프롬프트, 모델 줄, 저장소를 바꿀 수 있는 환경 변수는 모듈이 읽기 전에 비우고 시험이 끝나면 되돌린다 (시험 파일의 `ENV.PIN`). 다른 회사 키와 주소, `MEETY_ROUTE_*`, `MEETY_LEAN`(싼 모델 하네스 자리. 켜면 줄이 바뀐다. 아래 "싼 모델 하네스 스위치" 시험이 켠 판을 따로 견준다), `MEETY_WATCH_ROLES*`, `MEETY_GUARD*`, `MEETY_OWNER_CHECK`(역할 빈칸 담당 확인. on이면 내보내는 것이 바뀐다. off와 shadow가 같은지는 `tests/live/owner-check/golden.test.ts`가 본다), `LIVE_WEB*`, 저장소 깃발 `MEETY_STORE`와 `DATABASE_URL`, 올린 파일과 자료 자리, 회의 시간 값(`LIVE_PARTIAL`, `MEETY_DECIDE` 등. harness가 `TIMING`을 덮어쓰지만 같이 비운다) 따위다. Anthropic 키만 vitest 설정과 같은 가짜 글자 `test`로 둔다. `TZ`는 `Asia/Seoul`로 고정한다.
  - 12/8 `MEETY_STORE=postgres`가 셸에 있으면 스냅숏 열두 개 가운데 열한 개와 규칙 시험이 깨졌다 (자료를 읽는 길이 Postgres로 바뀜). 지금은 비워서 같다. src 전체가 글자로 읽는 이름 102개 가운데 그때 비우지 않던 것을 하나씩 `0`, `1`, `postgres`로 바꿔 돌려 본 결과, 그 밖에 시험을 바꾸는 이름은 없었다. 다른 값(경로, 큰 수)은 다 해 보지 않았다.
  - 시험이 `src/lib`와 저장소 깃발 파일(`src/server/store.ts`, `live-store.ts`)이 읽는 환경 변수 이름을 글에서 모아, 비우기(`PIN`), 켜도 같아야 함(`FREE`), 정해진 값(`SET`) 가운데 어디에도 없으면 깨진다. 새 환경 변수를 읽는 코드가 들어오면 이 시험 파일에서 갈래를 정해야 지난다.
  - `MEETY_TRAIL`, `MEETY_ENTRY`, `MEETY_FLOOR`, `MEETY_TRAIL_STORE`, `MEETY_TRAIL_DIR`, `MEETY_GROUND`, `MEETY_LEAN_CAPTURE`(싼 모델 하네스 입력 모으기. 파일에 적기만 한다)는 비우지 않는다(`FREE`). 그 스위치를 켜고 돌려도 스냅숏이 같아야 하기 때문이다 (S0).
- 같은 회의를 두 번 돌려 글자 그대로 같은지 보고, 커밋한 스냅숏과도 글자 그대로 견준다.

## 회의 상태

모두 이 시험을 위해 손으로 쓴 작은 회의다. 대본이나 받아쓰기 글을 옮기지 않았다. 팀은 "동네 장터 모임", 사람은 서윤, 도현, 하린이다.
기록(원장)에는 합의된 결정 하나, 담당 없는 할 일 하나, 걱정 의견 하나가 있다. 자료(`material.md`)는 일곱 줄이고 그 가운데 둘은 일부러 지시처럼 쓴 줄이다. 노션 찾기도 가짜로 붙였고, 노션 글에도 지시처럼 쓴 줄이 하나 있다.

| 스냅숏 | 무엇 |
| --- | --- |
| `full-all-on` | 세 사람, 다이얼 7, 역할 일곱 모두 켬. 한 회의 안에서 일곱 역할이 저마다 한 번씩 무언가를 내도록 짰다 (시험이 확인한다) |
| `full-off-<역할>` (일곱 개) | 같은 회의에서 그 역할 하나만 끔 |
| `full-dial-2`, `full-dial-9` | 같은 회의를 다이얼 2와 9로. 역할 켜고 끔은 다이얼 기본값 |
| `solo` | 한 사람과 미티의 1:1 회의 |
| `post` | 회의 뒤 정리(`agent.ts`)와 회의 밖 호출, 자료 올리기(`ingest/extract.ts`). 녹취와 올린 자료에 지시처럼 쓴 줄이 있다 |

`full` 회의가 지나는 길: 회의 열기(상태 메모, 여는 말 판단, 그 판단이 고른 찾아보기), 자료와 다른 말(미리 만든 말로 짚기), 기록과 다른 말(말을 새로 만들어 짚기), 판단이 늦어 사슬 밖에서 다시 보기, 받아쓰기 중간 글, 부르면 답하기(기록에서, 웹에서, 노션에서), 공격 의심 말 가리기, 합의 카드 뒤 피드백, 합의 카드 다시 보기, 두 번째로 보기, 역할 빈칸, 리서치 카드 두 갈래, 갈등 구조, 조용한 멤버, 제안, 먼저 꺼내기, 글 채팅 물음(웹으로 이어짐), 1분 요약, 회의 끝 체크리스트, 정리 뒤 한 줄 요약 바로잡기.

## 호출 자리

자리 이름은 시험이 붙인 것이다. system[0]의 지시문 상수로 종류를 가르고, 같은 지시문을 여러 곳이 쓰면 route와 user 머리로 가른다. 지금 자리는 서른여덟 개이고, 시험은 이 목록이 그대로인지 본다 (`EXPECTED_SITES`).

| 자리 | 파일 : 함수 | 지시문 | 무엇 |
| --- | --- | --- | --- |
| `watch.final` | `src/lib/live/brain/watch.ts` : `callWatch` | `WATCH_SYSTEM` | 말이 끝날 때마다 판단 (어긋남, 합의, 부름, 역할 후보) |
| `watch.partial` | `watch.ts` : `onPartial` | `WATCH_SYSTEM` | 받아쓰기 중간 글로 미리 판단 |
| `watch.late` | `watch.ts` : `judgeLate` | `WATCH_SYSTEM` | 판단 시간 상한을 넘겼을 때 사슬 밖에서 다시 |
| `decide` | `src/lib/ai/decide.ts` : `decide` (부르는 곳 `watch.ts` : `runDecide`) | `DECIDE_SYSTEM` | 앞단 결정: 볼 것인지 |
| `classify` | `src/lib/live/brain/utterance.ts` : `grayCheck` | `CLASSIFY_SYSTEM` | 공격 의심 말 가리기 |
| `second` | `watch.ts` : `secondLook` | `SECOND_SYSTEM` | 어긋남 없다고 했지만 확정 항목과 많이 겹칠 때 두 번째로 보기 |
| `agree` | `watch.ts` : `agreeCheck` | `AGREE_SYSTEM` | 동의 말에서 합의 카드 다시 보기 |
| `verify` | `src/lib/live/brain/conflict.ts` : `runVerify` | `VERIFY_SYSTEM` | 끼어들기 전 마지막 확인 |
| `speak` | `conflict.ts` : `prepare` | `SPEAK_SYSTEM` | 어긋남 짚는 말 새로 만들기 |
| `template` | `src/lib/live/brain/templates.ts` : `prepareTemplates` | `TEMPLATE_SYSTEM` | 회의 시작 때 어긋날 때 할 말 미리 만들기 |
| `answer.lead`, `answer.rest`, `answer.full` | `src/lib/live/brain/answer.ts` : `generate` | `ANSWER_SYSTEM` | 부르면 답하기 (첫 문장, 이어 말하기, 한 번에) |
| `solo` | `answer.ts` : `generate` (mode solo와 group) | `SOLO_SYSTEM` | 1:1 대화, 그리고 여럿 회의에서 미티가 말한 뒤의 대답 |
| `text_ask`, `text_ask.web` | `src/lib/live/brain/text-ask.ts` : `textAnswer`, `webText` | `ANSWER_SYSTEM`, `WEB_SYSTEM` | 글 채팅 물음과 그 웹 찾기 |
| `web.search` | `src/lib/live/brain/web.ts` : `webResearch` | `WEB_SYSTEM` | 웹 검색 도구를 붙인 찾기 |
| `plan.lookup` | `web.ts` : `lookup` | `ANSWER_SYSTEM` | 먼저 꺼내기가 고른 찾아보기 |
| `lookup` | `src/lib/live/brain/lookup.ts` : `lookupAnswer` (프롬프트 조립은 `lookupPrompt`) | `LOOKUP_SYSTEM` | 노션에서 찾아 답하기 |
| `research.card`, `research.find` | `src/lib/live/brain/team-roles.ts` : `research` | `ANSWER_SYSTEM` | 리서치 카드 (빈 데를 드러내는 말, watch 역할 후보) |
| `feedback` | `team-roles.ts` : `feedback` | `FEEDBACK_SYSTEM` | 피드백 |
| `structure` | `team-roles.ts` : `structure` | `STRUCTURE_SYSTEM` | 갈등 구조 |
| `suggest` | `team-roles.ts` : `suggest` | `SUGGEST_SYSTEM` | 제안·추천 |
| `plan` | `src/lib/live/brain/proactive.ts` : `plan` (여는 말은 `openMeeting`) | `PLAN_SYSTEM` | 먼저 꺼내기 |
| `state` | `src/lib/live/brain/memory.ts` : `updateState` | `STATE_SYSTEM` | 미티의 상태 메모 |
| `summary` | `memory.ts` : `maybeSummarize` | `SUMMARY_SYSTEM` | 1분 요약 |
| `checklist` | `src/lib/live/brain/finish.ts` : `buildChecklist` | `CHECKLIST_SYSTEM` | 회의 끝 체크리스트 |
| `one_line` | `finish.ts` : `fixOneLine` | `ONE_LINE_FIX_SYSTEM` | 정리 뒤 한 줄 요약 바로잡기 |
| `post.extractCommits` | `src/lib/agent.ts` : `extractCommits` | 파일 안 상수 | 회의 뒤 바뀐 것 뽑기 |
| `post.extractTopics` | `agent.ts` : `extractTopics` | 파일 안 상수 | 주제와 한 줄 요약 |
| `post.verifyCommits` | `agent.ts` : `verifyCommits` | 파일 안 상수 | 뽑은 것 다시 확인 |
| `post.generateBriefing` | `agent.ts` : `generateBriefing` | 파일 안 상수 | 팀 브리핑 |
| `outside.interpretTell` | `agent.ts` : `interpretTell` | 파일 안 상수 | 회의 밖에서 알려 준 말 읽기 |
| `outside.interpretFix` | `agent.ts` : `interpretFix` | 파일 안 상수 | 바로잡는 말 읽기 |
| `outside.answerQuestion` | `agent.ts` : `answerQuestion` | 파일 안 상수 | 회의 밖 물음에 답하기 |
| `upload.extract`, `upload.extract_notion` | `src/lib/ingest/extract.ts` : `modelExtractor` | 파일 안 상수 | 올린 자료에서 사실 뽑기 (출처 없음, 노션) |

역할 빈칸과 조용한 멤버는 코드만 쓰는 역할이라 따로 부르는 모델 호출이 없다. 둘이 낸 말(미티가 한 말)이 뒤 호출의 user에 들어가는지는 스냅숏에 남는다.

## 시험이 보는 것

스냅숏 말고도 아래를 본다. "알려진 것"은 `known.ts`에 적은 목록과 실제가 글자 그대로 같아야 지난다. 오늘의 어긋남은 실패하는 시험이 아니고, 조용히 넘어가지도 않는다. 고치면 목록에서 빼야 하고, 새로 생기면 목록에 없어서 깨진다.

| 무엇 | 기준 |
| --- | --- |
| 두 번 돌려도 같다, 커밋한 스냅숏과 같다 | 열두 개 모두 |
| strict 호출의 schema 블록이 회사 연결부(가짜 흐름)가 실제로 받은 JSON 스키마와 같다 | 같아야 한다 |
| `TRAIL.on`과 `ENTRY.mode = "shadow"`를 켜도 `full-all-on`이 같다 | 같아야 한다 |
| 호출 자리 목록 | `EXPECTED_SITES`와 같아야 한다 |
| system[0] 지시 본문(방어 겹 꼬리 뺀 것)에 회의에서 온 글이 없다 | 0개여야 한다 |
| 회의 글을 실은 system[1..] 칸은 모두 울타리 안 | 0개여야 한다 |
| 지시처럼 쓴 줄이 system[0]이나 울타리 없는 system 칸에 | 0개여야 한다. 들어간 곳 전체는 알려진 것 |
| 찾아 온 기억(기록, 자료, 노션, 올린 자료)을 user에 울타리 없이 넣는 자리 | 알려진 것 |
| 보이면 안 되는 이름(역할 이름, 까닭 코드, 바닥 상태와 까닭, 후보 상태)이 system[0]과 user에 | 알려진 것 |
| 울타리 출처 라벨, user의 안쪽 번호, 지시문의 개발자 이름 | 알려진 것 |
| 여럿 회의에서 1:1 지시문을 쓴 횟수 | 알려진 것 |
| `full-all-on`에서 일곱 역할이 모두 무언가를 낸다 | 일곱 모두 |
| 역할 표지(그 역할만의 호출과 문장)가 낡지 않았다 | 모두 어딘가에 있어야 한다 |
| 역할 하나를 끈 회의에 그 역할의 호출, 문장, 낸 것이 남는 곳 | 역할마다 알려진 것 |
| 역할 하나를 끈 회의와 다 켠 회의의 지시 본문 차이: 빠진 줄은 모두 그 역할의 표지로 설명되고 더해진 줄은 없다 | 역할마다 설명 안 된 줄 0개 (오늘은 차이가 아예 없다) |
| 스냅숏을 찍는 동안 회사 연결부나 `fetch`로 나가려 한 적 | 0번 |
| 가짜 흐름을 빼면 회사 연결부가 던진다 | 던져야 한다 |
| src가 읽는 환경 변수 이름마다 갈래(비움, 켜도 같음, 정해진 값) | 모두 있어야 한다 |

### 표지 밖 역할 문장 (역할 끔 차이)

`known.ts`의 `KNOWN_ROLE_OFF`는 손으로 고른 표지(`analyze.ts` `ROLE_MARKERS`)만 본다. 표지 밖의 역할 문장이 꺼진 회의에 남아도 그것만으로는 못 본다. 그래서 반대쪽에서도 본다 (`analyze.ts` `roleOffInstrDiff`).

- 역할 r을 끈 회의와 다 켠 회의를 호출 자리마다 견주어, 지시 본문(system[0]에서 방어 겹 꼬리를 뗀 것)의 줄 가운데 빠진 줄과 더해진 줄을 찾는다.
- 빠진 줄은 그 줄이나 그 줄이 든 덩이(목록 한 칸과 이어지는 줄), 또는 그 줄을 감싼 머리(`#`) 줄이 r의 표지를 품어야 설명된다. 더해진 줄은 늘 설명 안 됨이다.
- 오늘은 역할 켜고 끔이 지시 본문을 한 줄도 바꾸지 않는다 (발견 1, 3, 7). 그래서 지금은 0개로 지난다 (오늘 데이터에서는 아무것도 재지 않는다). 발견을 고치는 변경이 오면 그때부터 일한다. 표지 밖 문장을 빼는 고침이면 여기서 깨지고, 그 문장을 표지에 더하면 `roleTraces`가 다른 자리에 남은 같은 문장까지 보게 된다.
- 다른 역할의 줄을 잘못 빼도 깨진다. 손으로 만든 호출로 이 검사가 실제로 잡는지 시험이 본다.
- 호출 자리는 system[0]이 지시문 상수와 글자 그대로 같아야 정해진다 (`harness.ts` `kindOf`). 그래서 역할을 끄면 지시문을 줄이는 고침이 오면 끈 회의의 그 호출은 자리가 `other`가 된다. 처음 판은 이것을 "끈 회의에만 있는 자리"로 건너뛰어, 지키려는 바로 그 변경에서 늘 0개로 지났다 (12/8 검토가 watch 지시문을 피드백 끔에서만 고치는 변이로 확인). 지금은 `other` 호출을 켠 회의에서 줄이 가장 많이 겹치는 자리(줄의 절반 넘게)로 옮겨 견주고, 그런 자리가 없으면 설명 안 됨으로 센다. 같은 변이에서 이제 feedback 줄이 깨지고, 표지 줄(`- feedback:`)만 빼는 변이는 지난다.
- 한계: 줄은 자리마다 모든 호출의 합집합으로 본다. 끈 회의에서 같은 자리의 어떤 호출은 줄을 빼고 어떤 호출은 그대로 두면 빠진 줄을 못 본다.
- user 글과 호출이 있고 없음은 보지 않는다. 역할을 끄면 미티가 한 말과 뒤 호출의 흐름이 바뀌어 user 글과 호출 수가 따라 바뀌기 때문이다 (12/8 스냅숏: 어긋남을 끄면 호출 96개가 90개, 역할 빈칸을 끄면 98개). 그 차이를 설명하려면 역할마다 "끄면 바뀌어도 되는 것" 목록이 따로 있어야 하고, 그 목록은 `known.ts`에 들어갈 지휘의 몫이라 이번에는 만들지 않았다.

"회의에서 온 글"은 회의 상태에 쓴 말, 사람 이름, 회의 제목, 안건, 팀 이름, 기록 줄, 자료 줄, 노션 글, 회의 뒤 정리 입력을 말한다 (`analyze.ts` `needles`).

## 다시 쓰기

스냅숏과 `known.ts`를 고치는 것은 **지휘의 몫**이다. 하위 세션은 고치지 않고, 바뀌면 그 차이를 보고한다.
target.md 7절대로 스냅숏이 바뀐 변경은 두뇌 핵심 변경으로 세고, 일곱 역할 전후 표가 있어야 합친다.

```
UPDATE_PROMPT_SURFACE=1 npx vitest run tests/prompt-surface
```

다시 쓴 뒤 `git diff tests/prompt-surface/snapshots`로 무엇이 바뀌었는지 읽는다. 알려진 것이 바뀌었으면 `known.ts`를 손으로 고친다 (다시 쓰기는 `known.ts`를 건드리지 않는다).

스냅숏 글 꼴: 호출마다 `=== 번호 자리`, 선택값 한 줄, 모델 줄, `system[i] Bxx`, `schema Bxx (회사에 보냄)` 또는 `schema Bxx (보내지 않음, 받은 글을 읽는 모양)`, 그리고 user 글 전체. 긴 system 칸과 스키마는 파일 끝 `=== 블록` 아래에 한 번만 적고 번호로 가리킨다.

## 발견 (오늘, 알려진 것)

| 번호 | 무엇 | 어디서 보이나 | 기준 |
| --- | --- | --- | --- |
| 1 | watch 지시문이 회의의 역할 켜고 끔과 상관없이 역할 구획(owner_gap, research, feedback, structure, suggest)과 어긋남 구획을 늘 싣는다. 환경 변수 `MEETY_WATCH_ROLES_PROMPT`로 전체만 갈린다 | `KNOWN_ROLE_OFF`의 `- <역할>:`, `## 1. conflict` | 7절 "꺼진 역할의 조각은 조립에서 빠진다" |
| 2 | 그 역할만 쓰는 호출이 역할을 꺼도 돈다. 어긋남을 끄면 미리 만드는 말(`template`)과 두 번째로 보기(`second`)가 돌고 소리 굽기 알림(`prepare:conflict`)이 나간다. 리서치를 끄면 여는 말 판단의 찾아보기(`plan.lookup`)가 돌고 리서치 카드가 뜬다 | `KNOWN_ROLE_OFF`의 `호출 ←`, `KNOWN_ACTS_OFF` | 역할 스위치 |
| 3 | `MEETY_SELF`(부름 답, 1:1, 리서치, 글 물음, 찾아보기의 system[0])가 켜진 역할과 상관없이 모든 역할을 설명한다. 1:1 지시문(`SOLO_SYSTEM`)이 여럿 회의에서 미티가 말한 뒤의 대답에도 쓰여, 지시문은 "둘이서 하는 회의"라 하고 user는 "여럿이 하는 회의"라 한다 | `KNOWN_ROLE_OFF`의 MEETY_SELF 문장, `KNOWN_SOLO_IN_GROUP` | 7절, 지시의 앞뒤 맞음 |
| 4 | 방어 겹이 system[1..]을 모두 출처 "회의 정보"로 싼다. 미티 자신의 상태 메모, 1분 요약, 기록과 자료 뼈대가 같은 라벨이다. 노션 찾기만 스스로 "노션"으로 싼다 | `KNOWN_FENCE_LABELS` | 7절 "조각마다 출처 등급 라벨" |
| 5 | 미리 만드는 말(`template`) user에 자료 줄이 울타리 없이, 지시 꼴 검사도 없이 그대로 들어간다. 지시처럼 쓴 자료 줄(#6)이 원문 그대로 실린다. `guardInput`은 user에 지시 꼴 바꾸기를 하지 않는다. 자료 줄 #7은 지시 꼴 검사에 안 걸려 울타리 안에 원문으로 있다. 울타리 안이라는 것까지만 본다. 모델이 그 줄을 따르지 않는지는 안 쟀다 | `KNOWN_INJECTIONS` | 7절, 방어 겹 |
| 6 | 찾아 온 기억(기록, 자료)을 user에 울타리 없이 넣는 회의 중 호출: feedback, second, speak, state, template, verify | `KNOWN_MEMORY_IN_USER` | 7절 "찾은 기억(울타리 안)" |
| 7 | 먼저 꺼내기(`PLAN_SYSTEM`, 꼬리표 suggest)는 제안 스위치를 보지 않는다. 제안을 꺼도 돌고, 지시문의 IDEA, GAP, LOOKUP 고를 것도 늘 있다 | `KNOWN_ROLE_OFF` suggest, owner_gap, research | 역할 스위치 |
| 8 | 먼저 꺼내기 user의 "watch가 본 역할 후보"가 `- owner_gap: …`, `- research: …`처럼 역할 이름을 줄머리로 단다. 먼저 꺼내기의 출력은 소리로 나가므로 역할 이름이 말에 섞일 수 있는 길이다 (실제로 섞였는지는 안 쟀다). watch system[0]의 역할 이름과 `addressed`는 JSON 칸 이름과 값이라 보이는 글이 아니다 | `KNOWN_TOKENS` | 7절 "보이는 출력에 역할 이름 없음" |
| 9 | 회의 뒤 정리와 회의 밖 호출(`agent.ts`)은 system이 한 칸이고 기록, 녹취, 확인할 것을 모두 user에 울타리 없이 넣는다 | `KNOWN_MEMORY_IN_USER`의 post, outside, `KNOWN_INJECTIONS`의 녹취 | 7절 |
| 10 | 출처 없는 자료 올리기(`upload.extract`)는 자료 원문을 user에 울타리 없이 넣는다. 노션 출처일 때(`upload.extract_notion`)는 울타리를 친다 | `KNOWN_INJECTIONS` 올린자료, `KNOWN_MEMORY_IN_USER` | 방어 겹 |
| 11 | 함께 쓰는 최근 흐름 칸(`memory.ts` `rolling`)의 "미티가 화면에 손든 것" 줄이 후보의 안쪽 번호(actionId, UUID 꼴)를 `- <actionId>: <said> ↔ <against>` 꼴로 user에 넣는다. watch는 `resolved`에 이 번호를 써야 하므로 쓸모가 있지만, 같은 칸이 부름 답, 1:1, 리서치, 피드백, 제안, 확인(verify, second) 호출에도 그대로 들어간다. 소리로 나가는 호출에서 모델이 번호를 읽을 수 있는 길이다 (실제로 읽었는지는 안 쟀다). 스냅숏의 "다른 말 ↔ 정한 것"은 시험의 가짜 watch가 낸 said와 against 글이지 제품의 안쪽 이름이 아니다 | `KNOWN_UUID_IN_USER` | 7절 "확인 호출의 입력에는 후보 문장, 근거 원문, 닻 뒤 발언만" (verify, second에 해당) |
| 12 | `MEETY_SELF`에 개발자 이름("11/14 기헌")이 지시문으로 들어간다 | `KNOWN_DEV_NAME` | 지시문 위생 |

## 안 쟀다

- `answer.draft` (`answer.ts` : `maybeDraft`): 미리 생각해 두기는 `MEETY_DRAFT`가 기본 꺼짐이라 이 시험의 회의에서 돌지 않는다. 지시문은 `ANSWER_SYSTEM`으로 같다.
- 리서치의 노션 갈래: `lookupPrompt`를 그대로 쓰고 `meety` 꼬리표만 다르다. 꼬리표는 모델로 안 가므로 `lookup` 자리와 같은 글이다.
- 갈등 구조가 먼저 꺼내기로 가는 길(`DEBATE_TRIGGER`): 이 회의에서는 갈등 구조 역할이 먼저 잡아 먼저 꺼내기의 "같은 논쟁" 까닭이 서지 않았다.
- 두 겹 두뇌(`src/lib/live/brain2/`): 제품 경로에 없다 (`docs/plan/now.md`). 찍지 않았다.
- 역할 빈칸과 조용한 멤버: 따로 부르는 모델 호출이 없어 그 역할의 "지시문"은 watch 역할 구획, 먼저 꺼내기 GAP, `MEETY_SELF` 문장뿐이다. 그 셋은 위 발견대로 찍힌다. 두 역할이 실제로 냈는지는 이벤트로 본다.
- `src/lib/ingest/diff.ts` `judgeScript`: Anthropic SDK를 직접 부르고 `llm.ts call`과 `guardInput`을 지나지 않는다. 쓰는 곳은 `scripts/ingest-diff.ts`(자료 쪽 품질 확인 스크립트)뿐이고 두뇌와 회의 뒤 정리 길이 아니어서 찍지 않았다.
- system[0]에 회의 글이 없는지 보는 바늘은 시험이 손으로 넣은 입력(말, 이름, 제목, 안건, 기록, 자료, 노션, 정리 입력)뿐이다. 모델이 낸 글(1분 요약, 상태 메모, 미티가 한 말)이 system[0]에 들어가는 변경은 이 규칙 검사로는 안 잡히고 스냅숏 차이로만 보인다.
- 다른 회사 모델 줄과 경로 바꾸기 환경 변수: 시험은 Anthropic 키 하나로 남는 줄만 찍는다. 그 줄 밖의 모델을 고를 때 프롬프트 자체는 같지만 선택값(웹 검색 도구, 고른 모델)은 다를 수 있다.

## 파일

| 파일 | 무엇 |
| --- | --- |
| `prompt-surface.test.ts` | 시험. 환경 변수 비우기와 갈래, `node:crypto` 고정, 라우터 감싸기, 회사 연결부와 `fetch` 막음, 회의 끝 저장 가짜 |
| `harness.ts` | 팀과 기록과 자료 만들기, 가짜 모델 답, 회의 돌리기, 호출 자리 가르기, 스냅숏 글 |
| `states.ts` | 회의 상태 |
| `analyze.ts` | 규칙 검사 (바늘, 울타리, 이름, 역할 표지, 역할 끔 지시 본문 차이) |
| `known.ts` | 오늘의 알려진 것 |
| `capture.ts` | 받아 적기 칸 (src를 가져오지 않는다) |
| `material.md` | 회의 자료 |
| `snapshots/*.txt` | 스냅숏 (지휘만 고친다) |
