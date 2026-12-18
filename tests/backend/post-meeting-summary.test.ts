// 회의 뒤 정리 화면이 정한 것만 "정한 것"으로 세는지, 혼자 한 회의의 "화자 N"을 참석자 이름으로 바꾸는지 (11/14 맥미니 시험)
import { describe, expect, it } from "vitest";
import { groupResult } from "@/components/app/result-groups";
import { soloSpeaker } from "@/server/post-meeting";
import type { ResultChange } from "@/lib/client-api";

const ch = (type: string, status: string, op: ResultChange["op"] = "add", title = `${type}-${status}`): ResultChange =>
  ({ commitId: "c1", op, node: { id: title, type, status, title, body: "", topic: "", owner: null }, before: null, reason: "", review: "applied", evidence: [] }) as unknown as ResultChange;

describe("회의 뒤 정리 나누기", () => {
  it("안건, 의견, 사실, 한 사람 제안은 정한 것이 아니다", () => {
    const g = groupResult([
      ch("decision", "agreed"),
      ch("decision", "superseded", "supersede", "바뀐 결정"),
      ch("decision", "proposed"),
      ch("question", "open"),
      ch("question", "resolved"),
      ch("claim", "open"),
      ch("fact", "active"),
      ch("assumption", "active"),
    ]);
    expect(g.added.map((c) => c.node.title)).toEqual(["decision-agreed"]);
    expect(g.changed.map((c) => c.node.title)).toEqual(["바뀐 결정"]);
    expect(g.open.map((c) => c.node.title)).toEqual(["decision-proposed", "question-open"]);
    expect(g.opinions.map((c) => c.node.title)).toEqual(["claim-open", "fact-active", "assumption-active"]);
  });

  it("정한 것이 없는 회의는 0", () => {
    const g = groupResult([ch("question", "open"), ch("claim", "open")]);
    expect(g.added.length + g.changed.length).toBe(0);
  });
});

describe("혼자 한 회의의 화자 이름", () => {
  const temp = (n: number) => ({ speaker: `화자 ${n}`, speakerLabel: `화자 ${n}` });
  it("참석자 한 명, 화자도 임시 화자 하나면 그 이름", () => {
    expect(soloSpeaker(["지수"], [temp(1), temp(1)])).toBe("지수");
  });
  it("참석자가 여럿이거나 화자가 여럿이거나 등록된 목소리면 그대로", () => {
    expect(soloSpeaker(["지수", "민호"], [temp(1)])).toBeNull();
    expect(soloSpeaker(["지수"], [temp(1), temp(2)])).toBeNull();
    expect(soloSpeaker(["지수"], [{ speaker: "민호", speakerLabel: null }])).toBeNull();
    expect(soloSpeaker([], [temp(1)])).toBeNull();
  });
});
