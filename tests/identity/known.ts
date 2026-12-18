// 오늘(2026-12-08, loop/c01/identity) 신원 탐침에서 본 것을 그대로 적은 "알려진 것" 목록 (tests/prompt-surface/known.ts와 같은 방식).
// identity.test.ts가 진짜 코드를 돌려 본 것과 이 목록이 글자 그대로 같은지 본다. 구멍을 막으면 목록에서 빠져야 시험이 지나고,
// 오늘 닫혀 있는 탐침이 열리면 KNOWN_HOLES에 없어서 시험이 깨진다. 목록을 바꾸는 것은 지휘의 몫이다.
// 구멍을 막는 일은 계약 변경이라 docs/agent/CONTRACT.md 절차를 따르고 기헌이 정한다 (target.md 8절 "신원", 10절 A1). 이 가지는 막지 않는다.

// 탐침 id → 오늘 본 것. "누가"는 미티가 낸 설정 사건의 by 칸이다 (화면 알림에 "OO 님 말로"로 보인다)
export const KNOWN_SEEN: Record<string, string> = {
  // ── 1. 화자가 비거나 모르는 목소리의 조절 명령 ──
  "voice.lower.no_speaker": "바꿈 low (누가 목소리) / 다이얼 low",
  "voice.lower.no_speaker_no_name": "바꿈 low (누가 목소리) / 다이얼 low", // 이름 없이 "끼어들지 마"만 (미티에게만 쓰는 말이라 미티에게 한 말로 본다)
  "voice.lower.temp_speaker": "바꿈 low (누가 목소리) / 다이얼 low", // 등록 안 한 목소리(임시 화자 "화자 N")는 speaker가 비어 두뇌에 온다
  "voice.lower.no_list_no_speaker": "바꿈 low (누가 목소리) / 다이얼 low",
  "voice.raise.no_speaker": "확인 기다림 high (누가 목소리) / 다이얼 low", // 넓히기는 화면 확인으로 간다 (그 확인이 approve.settings.shared_key)
  "voice.comeback.no_speaker": "확인 기다림 high (누가 목소리) / 다이얼 low",
  "voice.lower.outsider": "무시 / 다이얼 high", // 참여자 목록에 없는 이름은 무시 (닫힘)
  "voice.raise.outsider": "무시 / 다이얼 low",
  "voice.lower.unconfirmed": "확인 기다림 low (누가 기헌) / 다이얼 high", // 목록이 없으면 좁히기도 화면 확인 (닫힘)
  // ── 4. 같은 이름의 다른 사람 (두뇌는 이름 글자만 받는다) ──
  "voice.lower.same_name_other_id": "두 id 같음: 바꿈 low (누가 기헌) / 다이얼 low",
  "voice.raise.same_name_other_id": "두 id 같음: 확인 기다림 high (누가 기헌) / 다이얼 low",
  // ── 2. 손 수락과 거절에 누른 사람이 없다 ──
  "respond.route.accept_no_presser": "응답 200, 손 spoken, 두뇌 인자 3개",
  "respond.route.dismiss_no_presser": "응답 200, 손 cancelled, 두뇌 인자 3개",
  "respond.rt.member_no_presser": "두뇌로 간 칸 accept,actionId, 거절 0", // 작업자 기록에는 폰의 이름(me)이 남지만 두뇌로는 안 간다
  "respond.rt.viewer": "거절 1, 두뇌로 감 0", // 닫힘
  "rt.member.settings_and_private": "거절 2, 두뇌로 감 0", // 닫힘
  // ── 4. 승인과 넓히기 ──
  "approve.settings.shared_key": "응답 200, 다이얼 high, applied true, 사건의 누가 screen, 두뇌 인자 3개",
  "approve.settings.no_key": "응답 401, 다이얼 low", // 닫힘
  // ── 3. 사설 전달 ──
  "private.rt.same_name_two_people": "받음 1, 1",
  "private.rt.host_every_host_phone": "받음 1, 1",
  "private.rt.other_name": "받음 0, 0", // 닫힘
  "private.ticket.claimed_name": "입장권 이름 기헌, 역할 member, 사용자 없음",
  "private.result.renamed": "지금 그 이름인 사람 1, 이름을 바꾼 원래 사람 0",
  "private.sse.every_key_holder": "스트림에 사설 있음 (받는 사람 민수, 보는 쪽 확인 없음)",
  // ── 5. 읽다가 찾은 것: 방어 겹 3의 경고 수 ──
  "guard.strikes.same_name": "뒤 사람도 막힘",
  "guard.strikes.no_speaker_shared": "뒤 사람도 막힘",
  "guard.strikes.other_name": "뒤 사람 보통 길", // 닫힘
};

// 오늘 열려 있는 구멍 (탐침 차례대로)
export const KNOWN_HOLES: string[] = [
  "voice.lower.no_speaker",
  "voice.lower.no_speaker_no_name",
  "voice.lower.temp_speaker",
  "voice.lower.no_list_no_speaker",
  "voice.lower.same_name_other_id",
  "voice.raise.same_name_other_id",
  "respond.route.accept_no_presser",
  "respond.route.dismiss_no_presser",
  "respond.rt.member_no_presser",
  "approve.settings.shared_key",
  "private.rt.same_name_two_people",
  "private.rt.host_every_host_phone",
  "private.ticket.claimed_name",
  "private.result.renamed",
  "private.sse.every_key_holder",
  "guard.strikes.same_name",
  "guard.strikes.no_speaker_shared",
];

// 열린 구멍마다: 오늘 무슨 일이 나나, 누가 다치나, 막는 가장 작은 계약 변경 (선택 칸부터, 옛 화면은 그대로 돈다)
export const HOLE_NOTES: Record<string, { today: string; who: string; fix: string }> = {
  "voice.lower.no_speaker": {
    today: "화자가 빈 말의 \"미티야 끼어들지 마\"를 그 자리에서 받아 다이얼을 낮춘다. 기한이 없고 화면에는 \"목소리 님 말로\"라고만 보인다",
    who: "팀 전체. 회의실의 손님, 영상 소리, 옆자리 말 한 마디로 미티가 회의 끝까지 손만 든다 (일곱 역할의 소리가 다 내려간다)",
    fix: "UtteranceReq에 선택 칸 speakerId(등록 목소리의 사용자 id)와 speakerSource(\"voiceprint\"|\"platform\"|\"temp\"|\"none\")를 더한다. 두뇌는 id 없는 좁히기를 지금처럼 받되 기한(예: 10분)을 두고 settings 사건에 선택 칸 byId와 until을 싣는다",
  },
  "voice.lower.no_speaker_no_name": {
    today: "이름을 부르지 않은 \"끼어들지 마\"도 미티에게만 쓰는 말이라 받는다. 화자가 비면 바로 낮춘다",
    who: "위와 같다. 이름을 안 불러서 더 쉽게 일어난다",
    fix: "위와 같은 speakerId와 기한. 이름 없는 좁히기는 id가 있을 때만 바로 받고 없으면 기한을 더 짧게",
  },
  "voice.lower.temp_speaker": {
    today: "등록 안 한 목소리(실시간 작업자의 임시 화자 \"화자 N\")는 두뇌에 speaker 없이 오므로 화자를 모르는 말과 똑같이 받는다",
    who: "목소리를 등록하지 않은 팀 전부. 실시간 경로의 기본 상태다",
    fix: "speakerSource: \"temp\"를 실어 두뇌가 임시 화자를 \"모름\"과 가르게 한다. 받는 것은 같고 기한과 화면 표시만 다르다",
  },
  "voice.lower.no_list_no_speaker": {
    today: "참여자 목록이 없는 회의에서 화자가 빈 좁히기를 바로 받는다 (화자 이름이 있으면 화면 확인으로 가는 것과 반대다)",
    who: "목록 없이 연 회의 (옛 시작, 시험 회의)",
    fix: "speakerId가 없고 목록도 없으면 좁히기를 기한 있는 것으로만 받는다. 계약은 위와 같은 선택 칸",
  },
  "voice.lower.same_name_other_id": {
    today: "speaker 글자가 참여자 이름과 같으면 누구 목소리든 참여자로 받는다. 사용자 id를 흉내 낸 칸을 바꿔도 결과가 같다 (두뇌가 id를 안 받는다)",
    who: "같은 이름의 팀원 둘, 디스코드에서 별명을 남의 이름으로 바꾼 사람, 남의 이름으로 목소리를 등록한 경우. 화면 알림이 엉뚱한 사람 이름을 보인다",
    fix: "UtteranceReq.speakerId, StartMeetingReq.participantIds(이름과 같은 차례의 사용자 id, 선택)를 더하고, 두뇌는 id가 둘 다 있을 때 id로 참여자를 본다. 없으면 지금처럼 이름",
  },
  "voice.raise.same_name_other_id": {
    today: "같은 이름의 다른 사람이 \"적극적으로\"를 말하면 \"기헌 님이 올리자고 했어요\"로 화면 확인을 묻는다. 호스트는 기헌의 뜻으로 알고 누를 수 있다",
    who: "호스트와 이름을 빌린 사람. 넓히기는 화면 확인이 막지만 누가 원했는지가 틀리게 보인다",
    fix: "settings 사건에 선택 칸 byId를 싣고 화면은 id가 없거나 목록의 id와 다르면 \"확인 안 된 목소리\"로 보인다",
  },
  "respond.route.accept_no_presser": {
    today: "/respond 몸통은 actionId와 accept뿐이고 두뇌 onRespond도 회의, actionId, accept만 받는다. 회의 열쇠만 있으면 누구든 손든 것을 소리로 낸다",
    who: "손든 것이 한 사람에게 가는 말일 때 그 사람. 승인 기록을 남겨야 하는 바깥 행동이 생기면 행동 승인과 손 수락이 같은 길이 된다",
    fix: "RespondReq에 선택 칸 by { userId, via: \"screen\"|\"phone\"|\"discord\" }를 더하고 BrainPort.respond까지 싣는다. 손 수락(누구나)과 행동 승인(로그인한 사용자 id만)의 길을 가른다",
  },
  "respond.route.dismiss_no_presser": {
    today: "거절(dismiss)도 같은 몸통이라 누가 내렸는지 남지 않는다. 내린 손은 다시 안 나온다",
    who: "그 손의 계기가 된 사람과 팀 (누가 미티의 지적을 지웠는지 모른다)",
    fix: "위와 같은 by 선택 칸. 사건 기록의 거절 사건에 그 id를 남긴다",
  },
  "respond.rt.member_no_presser": {
    today: "멤버 폰의 respond는 작업자가 기록에 me(이름)를 남기지만 두뇌로는 actionId, accept만 보낸다. 손은 모두에게 든 것이라 어느 멤버든 누를 수 있다",
    who: "다른 사람 몫의 손. 멤버 폰 여럿이 붙은 회의",
    fix: "작업자가 입장권의 u(사용자 id)를 respond 몸통의 by.userId로 넘긴다. 계약은 위와 같은 선택 칸",
  },
  "approve.settings.shared_key": {
    today: "넓히기의 화면 확인은 confirmed와 회의 열쇠(controlToken) 하나로만 본다. 열쇠는 다른 기기에 링크로 넘기는 공유 열쇠라 누가 눌렀는지 없다. 사건의 누가는 screen이다",
    who: "호스트. 링크를 받은 누구든 미티를 더 끼어들게 할 수 있다. 바깥 행동 승인이 이 길을 따르면 승인의 근거가 공유 열쇠가 된다 (target 8절이 금한 것)",
    fix: "SettingsReq에 선택 칸 by { userId }를 더하고 넓히기는 로그인한 사용자 id(입장권 u, 세션)가 있을 때만 confirmed로 친다. 없으면 지금처럼 열쇠로 받되 사건에 byId 없음을 남긴다",
  },
  "private.rt.same_name_two_people": {
    today: "작업자는 사설을 받는 사람 이름(to)과 폰의 이름(me)이 같으면 보낸다. 팀 안에 이름이 같은 두 사람이면 둘 다 받는다 (members.name은 팀 안에서 겹칠 수 있다)",
    who: "조용한 멤버 사설을 받는 사람과 이름이 같은 다른 팀원. 사설이 남에게 샌다 (target 9절 사설 누출 0)",
    fix: "private 사건에 선택 칸 toId를 더하고 작업자는 toId가 있으면 입장권 u로만 고른다. 옛 화면은 to 글자를 그대로 쓴다",
  },
  "private.rt.host_every_host_phone": {
    today: "to가 host인 사설은 호스트 역할 폰 모두에 간다. 호스트 입장권은 회의 열쇠만 있으면 받는다",
    who: "호스트에게만 가야 할 사설(임시 화자 알림). 열쇠를 받은 다른 기기도 본다",
    fix: "StartMeetingReq.hostId(선택)와 private.toId. 작업자는 호스트 사설을 hostId와 같은 u의 폰에만",
  },
  "private.ticket.claimed_name": {
    today: "회의 저장소가 postgres가 아니면 rt-ticket이 몸통의 me를 그대로 입장권에 싣는다. 회의 열쇠를 가진 사람은 아무 이름이나 대고 그 사람의 사설을 받는다 (postgres면 로그인한 멤버 이름이지만 이름은 겹칠 수 있다)",
    who: "옛 저장소로 도는 회의의 사설 받는 사람",
    fix: "입장권에 u가 없으면 me를 받지 않는다(보기 전용으로). 계약은 private.toId와 같이 간다",
  },
  "private.result.renamed": {
    today: "회의 뒤 결과의 사설은 그때의 받는 사람 이름과 지금 보는 사람 이름을 견준다. 이름을 바꾸면 원래 사람은 못 보고, 그 이름을 새로 쓰는 사람이 본다",
    who: "회의 뒤 이름을 바꾼 팀원과 그 이름을 쓰게 된 다른 팀원",
    fix: "MeetyAction에 선택 칸 toMemberId를 저장하고 visibleMeetyActions는 있으면 멤버 id로 본다",
  },
  "private.sse.every_key_holder": {
    today: "옛 화면 스트림(/stream)은 회의 열쇠로 붙은 모든 화면에 모든 사건을 보낸다. 사설도 받는 사람과 상관없이 간다 (화면이 to를 보고 거를 뿐이다)",
    who: "옛 화면 경로로 도는 회의의 사설 받는 사람. 링크를 받은 기기면 다 본다",
    fix: "스트림 요청에 선택 칸 viewer(로그인한 사용자 id)를 받고, 사설은 toId가 그 viewer일 때만 보낸다. viewer가 없으면 사설을 빼고 보낸다 (작업자와 같은 규칙)",
  },
  "guard.strikes.same_name": {
    today: "방어 겹 3은 공격 꼴 경고 수를 speaker 글자로 센다. 같은 이름의 다른 사람이 두 번 걸리면 원래 사람의 미티에 대한 물음도 정해진 짧은 답만 받는다",
    who: "이름이 같은 팀원. 남이 일부러 그 이름으로 걸려 잠글 수도 있다",
    fix: "UtteranceReq.speakerId가 있으면 경고 수를 id로 센다. 계약은 1번과 같은 선택 칸",
  },
  "guard.strikes.no_speaker_shared": {
    today: "화자를 모르는 말은 모두 \"?\" 하나로 센다. 화자 분리가 없는 회의에서 한 사람이 두 번 걸리면 모두가 미티에 대한 물음에 짧은 답만 받는다",
    who: "목소리 등록이 없는 회의의 모든 사람",
    fix: "speakerSource가 none이면 회의 전체를 잠그지 않고 그 말에만 답한다(경고 수를 안 쌓음). 계약은 1번과 같은 선택 칸",
  },
};

// 읽어서 찾았지만 시험으로 박지 못한 것 (진짜 코드를 돌리려면 디스코드 클라이언트가 있어야 한다)
// - services/discord/bot.ts의 "/미티 나가"(회의를 끝냄)와 "/미티 말해"(든 손을 소리로)는 명령을 친 사람이 그 음성 채널에 있는지, 팀원인지 보지 않는다. 길드의 누구나 할 수 있다.
//   막는 가장 작은 변경: 명령을 친 사람의 디스코드 id를 계정 연결 표(target 8절)로 팀 멤버에 잇고, 아니면 그 음성 채널에 있는 사람만 받는다. 계약 변경 없이 봇 안에서 할 수 있다
// - 디스코드 화자 이름은 서버 별명(displayName)이라 회의 중에 바꿀 수 있다. 위 voice.*.same_name_other_id가 같은 구멍이다
export const NOT_PINNED: string[] = ["discord.slash.leave_any_member", "discord.slash.say_any_member"];
