// 미티 → 음성 채널 글 채팅 (11/14 기헌: "미티 지금 디코 채팅은 못 쳐?")
//   - 화면 카드(show: 찾은 것과 출처, 기준표, 길게 말할 것의 전부)는 화면이 없으니 글로 올린다 (같은 actionId는 한 번)
//   - 리서치를 말로 했는데 카드가 없으면 그 말과 근거를 올린다 (전부터 하던 것)
//   - 사람이 말로 "채팅에 올려 줘"라고 하면 미티가 방금 한 말(이나 카드)을 올린다. "찾아서 올려 줘"면 미티의 다음 말을
// 미티를 부르지 않은 말("채팅에 올려 줘"만)은 미티가 1분 안에 말했을 때만 미티에게 한 말로 본다
import type { AgentEvent, Evidence } from "../../src/lib/live/contract";
import { canvasText, cardText, chatAsk, saidText, WAKE } from "./text";

const RECENT_MS = 60_000; // 부르지 않은 "채팅에 올려 줘"를 미티에게 한 말로 보는 때
const LAST_MS = 180_000; // "방금 것"으로 올릴 수 있는 때
const WAIT_MS = 60_000; // "찾아서 올려 줘" 뒤 다음 말을 기다리는 때
const AGAIN_MS = 20_000; // 방금 올린 것을 또 올리지 않는 때
const JOIN_MS = 10_000; // 대답이 두 조각(첫 줄, 나머지)으로 오면 한 글로
// 내용 없는 짧은 말은 "방금 한 말"로 치지 않는다: 받침말("한번 찾아볼게요.")과 올려 달라는 말에 대한 대답("네, 채팅에 올릴게요.")
const NOT_CONTENT = /^.{0,30}(?:찾아\s*볼게요|찾고\s*있어요|잠깐만요|잠시만요|네\?|올릴게요|올려\s*드릴게요|올렸어요|채팅에)[^.?!]{0,10}[.!?]?$/;

// 미티가 마지막으로 내놓은 것: 카드(글이 다 됨) 또는 소리로 한 말(올릴 때 글로 만든다)
type Out = { id: string; at: number; card?: string; said?: string; evidence: Evidence[]; postedAt: number };

const KNOWN = new Set(["show", "speak"]);
const isAgent = (ev: AgentEvent | { type: string }): ev is AgentEvent => KNOWN.has(ev.type);

export class ChatRelay {
  private posted = new Set<string>(); // 카드를 올린 actionId
  private last: Out | null = null;
  private waitUntil = 0;

  constructor(
    private post: (text: string) => void,
    private now: () => number = Date.now,
  ) {}

  agent(ev: AgentEvent | { type: string }) {
    if (!isAgent(ev)) return;
    const t = this.now();
    if (ev.type === "show") {
      const card = canvasText(ev.canvas);
      if (!card || this.posted.has(ev.actionId)) return;
      this.posted.add(ev.actionId);
      this.send((this.last = { id: ev.actionId, at: t, card, evidence: [], postedAt: 0 }));
      return;
    }
    if (ev.type !== "speak" || ev.kind === "ack" || this.posted.has(ev.actionId)) return; // 카드가 올라간 말은 카드가 그 말의 전부다
    if (NOT_CONTENT.test(ev.text.trim())) return;
    const prev = this.last;
    let o: Out;
    if (ev.kind === "answer" && prev?.said !== undefined && !prev.postedAt && t - prev.at < JOIN_MS) {
      o = prev;
      o.said = `${o.said} ${ev.text}`;
      o.evidence = [...o.evidence, ...ev.evidence];
      o.at = t;
    } else this.last = o = { id: ev.actionId, at: t, said: ev.text, evidence: ev.evidence, postedAt: 0 };
    const card = ev.kind === "research" ? cardText(ev.text, ev.evidence) : null;
    if (card) {
      this.posted.add(ev.actionId);
      o.card = card;
      this.send(o);
    } else if (this.waitUntil > t) this.send(o);
  }

  // 사람 말 (Discord 이름이 붙은 final). 미티에게 채팅에 올려 달라는 말이면 올리거나(true) 다음 말을 기다린다
  heard(text: string): boolean {
    const want = chatAsk(text);
    if (!want) return false;
    const t = this.now();
    const toMeety = WAKE.test(text) || (!!this.last && t - this.last.at < RECENT_MS);
    if (!toMeety) return false;
    if (want === "next" || !this.last || t - this.last.at > LAST_MS) {
      this.waitUntil = t + WAIT_MS;
      return false;
    }
    if (!(this.last.postedAt && t - this.last.postedAt < AGAIN_MS)) this.send(this.last);
    return true;
  }

  private send(o: Out) {
    o.postedAt = this.now();
    this.waitUntil = 0;
    this.post(o.card ?? saidText(o.said ?? "", o.evidence));
  }
}
