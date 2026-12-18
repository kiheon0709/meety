// Discord 글 채팅에 올리는 말. 짧고 평범하게
import type { CanvasSpec, ChecklistItem, Evidence } from "../../src/lib/live/contract";
import { leftText, minutesText } from "../../src/lib/live/time-limit";
import { quotaText } from "../../src/lib/client-api/http";
import type { QuotaDetails } from "../../src/lib/client-api/contract";

// 들어올 때 한 번. Discord는 녹음 알림을 띄워 주지 않아 미티가 직접 알린다
// r: 끝나면 지우기 설정 (MEETY_EPHEMERAL, src/server/retention-config.ts). 켜져 있을 때만 지운다고 말한다 (웹 안내 창 BetaNotice와 같은 때)
// limitMin: 베타 팀 시간 한도 (MEETY_TEAM_MAX_MINUTES, 팀마다 회의를 모두 합친 분. 0이면 없음)
export function noticeText(r: { on: boolean; transcriptMinutes: number; resultHours: number } = { on: false, transcriptMinutes: 0, resultHours: 24 }, limitMin = 0): string {
  const lines = [
    "미티가 이 음성 채널에 들어왔어요. 지금부터 회의를 듣고 기록해요.",
    "- 말소리는 받아쓰기와 미티 목소리를 위해 받아쓰기 회사로, 받아쓴 글은 미티가 생각하도록 AI 모델 회사로 보내요. 자세한 것은 미티 사이트의 안내에 있어요.",
  ];
  if (r.on) {
    const t = r.transcriptMinutes > 0 ? `정리가 끝나고 ${r.transcriptMinutes}분 뒤` : "정리가 끝나면 바로";
    lines.push(`- 지금은 베타라서 받아쓴 글은 ${t}, 회의 정리는 ${r.resultHours}시간 뒤 미티에서 지워요. 이 채널에 미티가 올린 글은 Discord에 남아요.`);
  }
  if (limitMin > 0) lines.push(`- 베타는 팀마다 회의를 모두 합쳐 ${minutesText(limitMin)}까지예요. 시간이 되면 미티가 정리하고 나가요.`);
  lines.push("- 미티를 내보내려면 `/미티 나가`를 쳐 주세요.");
  return lines.join("\n");
}

// 미티가 스스로 나갈 때 (presence.ts, bot.ts)
export const LEAVE = {
  emptySoon: (ms: number) => `다들 나가셔서 ${ms >= 60_000 && ms % 60_000 === 0 ? `${ms / 60_000}분` : `${Math.round(ms / 1000)}초`} 뒤에 회의를 마칠게요. 다시 들어오시면 이어서 해요.`,
  idleWarn: (graceMs: number) => `아직 계세요? 말이 없으면 ${graceMs >= 60_000 ? `${Math.round(graceMs / 60_000)}분` : `${Math.round(graceMs / 1000)}초`} 뒤에 나갈게요.`,
  idle: "말이 없어서 회의를 마칠게요. 정리해서 여기에 올릴게요.",
  shutdown: "미티 서버를 새로 받느라 잠깐 나갔다 올게요. 지금까지 회의는 여기서 마쳐요. 다시 부르려면 `/미티 들어와`를 쳐 주세요.",
  stale: "미티 서버가 다시 켜져서 앞 회의에서 나왔어요. 다시 부르려면 `/미티 들어와`를 쳐 주세요.",
};

// 미티가 말로 할 첫인사 (들리는 알림)
export const DISCORD_HELLO = "안녕하세요, 미티예요. 지금부터 회의를 듣고 기록할게요.";

const STATUS: Record<ChecklistItem["status"], string> = { done: "정함", open: "아직", no_owner: "담당 없음" };

// 회의 끝 정리. 2000자(Discord 한 글 한도) 안으로 자른다
// empty: 받아쓴 말이 하나도 없던 회의 (두뇌가 정리로 넘기지 않는다)
export function summaryText(s: { url?: string; oneLine?: string; topics?: string[]; items?: ChecklistItem[]; done: boolean; empty?: boolean }): string {
  if (s.empty && !s.items?.length) return "회의가 끝났어요. 받아쓴 말이 없어서 정리할 것이 없어요.";
  const lines = [s.done ? "회의 정리가 끝났어요." : "회의가 끝났어요. 정리는 아직 하는 중이에요."];
  if (s.oneLine) lines.push("", `한 줄로: ${s.oneLine}`);
  if (s.topics?.length) lines.push("", "다룬 것", ...s.topics.slice(0, 8).map((t) => `- ${t}`));
  if (s.items?.length) lines.push("", "체크리스트", ...s.items.slice(0, 10).map((i) => `- ${i.agenda} (${STATUS[i.status] ?? i.status})${i.note ? `: ${i.note}` : ""}`));
  if (s.url) lines.push("", `자세한 기록: ${s.url}`);
  const out = lines.join("\n");
  return out.length > 1900 ? `${out.slice(0, 1890)}…` : out;
}

// 미티가 할 말을 참고 손을 들었다 (사람이 말하는 중이라 끼어들지 않음). 화면이 없으니 글로 알리고 명령으로 받는다
export function handText(preview: string): string {
  return `미티가 할 말이 있어요: ${preview.slice(0, 300)}\n들으려면 \`/미티 말해\`를 쳐 주세요.`;
}

// 리서치 카드: 미티가 말한 것의 근거를 글로 남긴다 (소리로는 출처를 다 못 읽는다)
export function cardText(text: string, evidence: Evidence[]): string | null {
  const ev = evidence.filter((e) => e.label).slice(0, 5);
  if (!ev.length) return null;
  const lines = [`미티가 찾은 것: ${text.slice(0, 300)}`, "근거", ...ev.map((e) => `- ${e.label}${e.quote ? ` ("${e.quote.slice(0, 120)}")` : ""}`)];
  return lines.join("\n").slice(0, 1900);
}

// 화면 카드(show)를 글로. Discord엔 화면이 없어 카드 대신 글 채팅에 올린다 (venue.ts: 두뇌도 그렇게 안다). 그림(flow)은 글로 못 옮겨 뺀다
export function canvasText(c: CanvasSpec): string | null {
  const cut = (x: string | number, n = 200) => String(x).slice(0, n);
  let lines: string[];
  if (c.kind === "text") lines = [`**${cut(c.title, 80)}**`, ...c.lines.slice(0, 12).map((l) => `- ${cut(l, 300)}`)];
  else if (c.kind === "compare") lines = [`**${cut(c.title, 80)}**`, ...c.rows.slice(0, 8).map((r) => `- ${cut(r.label, 40)}: ${cut(c.aLabel, 30)} ${cut(r.a)} / ${cut(c.bLabel, 30)} ${cut(r.b)}`)];
  else if (c.kind === "table") lines = [`**${cut(c.title, 80)}**`, `기준: ${c.columns.slice(0, 8).map((x) => cut(x, 30)).join(", ")}`, ...c.rows.slice(0, 8).map((r) => `- ${cut(r.label, 40)}: ${r.cells.slice(0, 8).map((x) => cut(x, 60)).join(" · ")}`)];
  else if (c.kind === "timeline") lines = [`**${cut(c.title, 80)}**`, ...c.points.slice(0, 10).map((p) => `- ${cut(p.date, 20)} ${cut(p.label, 120)}${p.current ? " (지금)" : ""}`)];
  else if (c.kind === "bar") lines = [`**${cut(c.title, 80)}**`, ...c.data.slice(0, 10).map((d) => `- ${cut(d.name, 60)}: ${d.value}${c.unit ?? ""}`)];
  else if (c.kind === "evidence") lines = ["**근거**", ...c.items.filter((e) => e.label).slice(0, 6).map((e) => `- ${cut(e.label)}${e.quote ? ` ("${cut(e.quote, 120)}")` : ""}${e.loc && /^https?:/.test(e.loc) ? ` ${e.loc}` : ""}`)];
  else return null;
  if (lines.length < 2) return null;
  const out = lines.join("\n");
  return out.length > 1900 ? `${out.slice(0, 1890)}…` : out;
}

// 미티가 소리로 한 말을 글로 (사람이 "채팅에 올려 줘"라고 했을 때)
export function saidText(text: string, evidence: Evidence[] = []): string {
  const ev = evidence.filter((e) => e.label).slice(0, 5);
  const lines = [`미티가 한 말: ${text.slice(0, 900)}`, ...(ev.length ? ["근거", ...ev.map((e) => `- ${e.label.slice(0, 200)}${e.loc && /^https?:/.test(e.loc) ? ` ${e.loc}` : ""}`)] : [])];
  return lines.join("\n").slice(0, 1900);
}

// 사람이 말로 채팅에 올려 달라고 했나 ("그거 채팅에 올려 줘", "방금 말한 거 글로 남겨 줘", "링크 채팅에 줘", "화면에 띄워 줘").
// "next": 아직 없는 것을 찾아서 올려 달라 ("찾아서 채팅에 올려 줘") → 미티의 다음 말을 올린다. "now": 방금 것을 올린다
const TO_CHAT = /(?:채팅|챗|디코|디스코드)\s*(?:방|창)?\s*(?:에|으로|로|에다|에다가)?\s*(?:좀|다|도|바로)?\s*(?:올려|남겨|보내|적어|써|붙여|띄워|줘|달라)|(?:글|텍스트|문자)\s*(?:로|으로)\s*(?:좀|도|다)?\s*(?:남겨|올려|보내|적어|써|줘)|(?:링크|주소|출처|URL)\s*(?:좀|를|을|도)?\s*(?:채팅\S*|글\S*)?\s*(?:줘|올려|보내|남겨|알려)|화면에\s*(?:좀\s*)?(?:띄워|보여)/i;
const FIND = /찾아|검색|알아봐|조사/;
export const WAKE = /미티|미띠|밋티|밋띠|메티/;
export function chatAsk(text: string): "now" | "next" | null {
  if (!TO_CHAT.test(text)) return null;
  return FIND.test(text) ? "next" : "now";
}

// 팀 베타 시간이 얼마 안 남았을 때 (두뇌 time_left)
export function timeLeftText(seconds: number): string {
  return `베타 시간이 ${leftText(seconds)} 남았어요. 시간이 되면 미티가 정리하고 나가요.`;
}

// /미티 들어와가 안 될 때. 한도(베타 시간, 회의 수, 한 달 한도)면 웹과 같은 말로 (client-api quotaText)
export function joinFailText(e: unknown): string {
  const q = e as { code?: string; details?: QuotaDetails };
  if (q?.code === "quota_exceeded" && q.details) return `미티가 들어가지 못했어요. ${quotaText(q.details)}`;
  return `미티가 들어가지 못했어요: ${e instanceof Error ? e.message : String(e)}`;
}

// 빗금 명령 답 (본 사람에게만 보이는 답이 많다). 다음에 무엇을 하면 되는지까지 쓴다
const WHERE = "미티 웹 → 설정 → 연동과 자료 → 디스코드에서 쓰기";
export const REPLY = {
  notLinked: `이 서버는 아직 미티 팀과 이어지지 않았어요. ${WHERE}에서 연결 코드를 만든 뒤, 여기서 \`/미티 연결\`을 치고 코드 칸에 붙여 넣어 주세요.`,
  noVoice: "먼저 음성 채널에 들어간 뒤 `/미티 들어와`를 다시 쳐 주세요.",
  stage: "스테이지 채널에서는 아직 못 써요. 일반 음성 채널에 들어가 `/미티 들어와`를 쳐 주세요.",
  already: (ch: string) => `미티는 이미 ${ch} 채널에 있어요. 거기서 끝내려면 \`/미티 나가\`를 쳐 주세요.`,
  joined: (ch: string) => `미티가 ${ch} 채널에 들어왔어요. 끝내려면 \`/미티 나가\`를 쳐 주세요.`,
  noMeeting: "지금 미티가 들어간 회의가 없어요. 음성 채널에서 `/미티 들어와`로 불러 주세요.",
  leaving: (ch: string) => `회의를 끝낼게요. 정리가 끝나면 ${ch} 채널 글 채팅에 올려 둘게요.`,
  noHand: "지금 미티가 참고 있는 말이 없어요.",
  saying: "미티가 말할게요.",
  linkNoPerm: "서버 관리 권한이 있는 사람만 미티 팀과 이을 수 있어요. 서버 관리자에게 `/미티 연결`을 부탁해 주세요.",
  linkBadCode: `코드가 맞지 않거나 30분이 지났어요. ${WHERE}에서 새로 만들어 주세요. 코드만 붙여 넣어야 해요.`,
  linkFailed: `잇지 못했어요. ${WHERE}에서 코드를 새로 만들어 다시 해 주세요.`,
  // 글 채팅에서 @Meety로 물었을 때
  askOutside: "미티는 회의 중일 때 그 음성 채널의 글 채팅에서만 글로 답해요. 음성 채널에 들어가 `/미티 들어와`로 불러 주세요.",
  askEmpty: "물음을 못 읽었어요. 답글로 물을 땐 @Meety를 켜 두거나, 글에 @Meety를 붙여 다시 물어 주세요.",
  askBusy: "앞 물음에 답하는 중이에요. 답이 올라온 뒤에 다시 물어 주세요.",
  linked: (replaced: boolean) => `${replaced ? "앞서 이어 둔 팀 대신 " : ""}이 서버를 미티 팀과 이었어요. 음성 채널에 들어가 \`/미티 들어와\`를 쳐 보세요.`,
};

