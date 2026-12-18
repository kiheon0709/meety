// 첫 행동 종류: 승인된 결정 내보내기 (target.md 8절 마지막 줄, 10절 A2).
// 가짜 쓰기와 가짜 다시 읽기로만 돈다. export.ts는 부르지 않는다 (같은 식인지 견주려고 nodeVersion만 읽는다).
// 보는 것: 카드 글과 인자의 출처, 멱등 열쇠가 오늘의 exports.idempotency_key와 같은 꼴, 영수증 다시 읽기, 격리, 다시 보기.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { nodeVersion, type ExportNode } from "../../src/lib/integrations/export";
import { ActionRunner } from "../../src/lib/actions/machine";
import { MemoryActionStore } from "../../src/lib/actions/store";
import { EXPORT_DECISIONS, exportDecisionArgs, exportDecisionsKind, exportKey, exportMarker, exportStatusText, exportVersion, type ExportReadBack, type ExportWriteReq } from "../../src/lib/actions/kinds/export-decisions";
import type { ActionPolicy, TargetRef } from "../../src/lib/actions/types";
import { Clock, never, tick } from "./fixture";

const NOTION: TargetRef = { connector: "notion_api", target: "ds:fedcba9876543210fedcba9876543210" };
const DISCORD: TargetRef = { connector: "discord", target: "webhook:123456789012345678" };
const POLICY: ActionPolicy = {
  allow: [
    { kind: EXPORT_DECISIONS, ...NOTION },
    { kind: EXPORT_DECISIONS, ...DISCORD },
  ],
  proposalTtlMs: 24 * 3600_000,
  approvalTtlMs: 10 * 60_000,
};
const node = (f: Partial<ExportNode> = {}): ExportNode => ({ id: "N1", type: "decision", title: "입구는 웹으로", body: "봇은 다음 단계", status: "agreed", superseded_by: null, ...f });
const login = { kind: "login" as const, userId: "u-host" };

// 가짜 노션: 표시로 먼저 찾고, 있으면 고치고, 없으면 만든다 (오늘 notionTarget과 같은 멱등 방식)
function fakeNotion() {
  const pages = new Map<string, { marker: string; title: string; status: string }>();
  const writes: ExportWriteReq[] = [];
  let n = 0;
  const write = async (req: ExportWriteReq) => {
    writes.push(req);
    const hit = [...pages.entries()].find(([, p]) => p.marker === req.marker);
    const id = hit ? hit[0] : `page-${++n}`;
    pages.set(id, { marker: req.marker, title: req.node.title, status: exportStatusText(req.node.status, req.node.superseded_by) });
    return { id, created: !hit };
  };
  const read = async ({ ref }: { ref: string }): Promise<ExportReadBack> => {
    const p = pages.get(ref);
    return p ? { found: true, id: ref, ...p } : { found: false };
  };
  const find = async ({ marker }: { marker: string }): Promise<ExportReadBack> => {
    const hit = [...pages.entries()].find(([, p]) => p.marker === marker);
    return hit ? { found: true, id: hit[0], ...hit[1] } : { found: false };
  };
  return { pages, writes, write, read, find };
}

function runnerWith(kindDeps: Parameters<typeof exportDecisionsKind>[0]) {
  const clock = new Clock();
  const store = new MemoryActionStore();
  const r = new ActionRunner({ store, clock: clock.now, sleep: tick, policy: POLICY, kinds: [exportDecisionsKind(kindDeps)] });
  return { r, store, clock };
}

describe("오늘의 export.ts와 같은 식", () => {
  it("버전 해시가 nodeVersion과 같다", () => {
    for (const n of [node(), node({ status: "superseded", superseded_by: "N9" }), node({ title: "", body: "가\u0000나" }), node({ status: "withdrawn" })]) expect(exportVersion(n)).toBe(nodeVersion(n));
  });
  it("상태 글, 표시, 멱등 열쇠의 꼴이 export.ts와 같다", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src", "lib", "integrations", "export.ts"), "utf8");
    expect(src).toContain('const STATUS_LABEL: Record<string, string> = { agreed: "확정", superseded: "바뀜", withdrawn: "철회" };');
    expect(src).toContain('n.status === "superseded" && n.superseded_by ? `바뀜 → ${n.superseded_by}`');
    expect(src).toContain("const marker = (spaceId: string, nodeId: string) => `${spaceId}:${nodeId}`;");
    expect(src).toContain("const key = `${spaceId}:${n.id}:${t.connector}:${t.target}`;");
    expect(src).toContain("status IN ('agreed','superseded','withdrawn')");
    expect(exportStatusText("agreed", null)).toBe("확정");
    expect(exportStatusText("superseded", "N9")).toBe("바뀜 → N9");
    expect(exportMarker("S1", "N1")).toBe("S1:N1");
    expect(exportKey("S1", "N1", NOTION)).toBe(`S1:N1:notion_api:${NOTION.target}`);
  });
});

describe("제안의 내용", () => {
  it("인자는 팀, 노드, 제목, 본문, 상태, 바뀐 곳이고 값마다 출처가 붙는다. 카드 글에 출처가 보인다", () => {
    const f = fakeNotion();
    const { r } = runnerWith(f);
    const args = exportDecisionArgs("S1", node(), { spaceId: "settings", node: "material" });
    expect(args.map((a) => `${a.name}:${a.grade}`)).toEqual(["spaceId:settings", "nodeId:material", "title:material", "body:material", "status:material", "supersededBy:material"]);
    expect(r.propose({ id: "x1", kind: EXPORT_DECISIONS, target: NOTION, args, by: "worker" }).state).toBe("proposed");
    const card = r.get("x1")!.content;
    expect(card).toContain("노션 결정 DB");
    expect(card).toContain("제목: 입구는 웹으로 (출처: 자료)");
    expect(card).toContain("상태: 확정");
    expect(card).toContain("팀: S1 (출처: 화면)");
  });
  it("내보낼 수 없는 결정, 허용 목록 밖의 쓸 곳, 모르는 연결은 제안이 안 된다", () => {
    const { r } = runnerWith(fakeNotion());
    const g = { spaceId: "settings", node: "material" } as const;
    expect(r.propose({ id: "x1", kind: EXPORT_DECISIONS, target: NOTION, args: exportDecisionArgs("S1", node({ status: "proposed" }), g), by: "settings" }).refused).toBe("args_invalid");
    expect(r.propose({ id: "x2", kind: EXPORT_DECISIONS, target: { connector: "notion_api", target: "ds:other" }, args: exportDecisionArgs("S1", node(), g), by: "settings" }).refused).toBe("target_not_allowed");
    expect(r.propose({ id: "x3", kind: EXPORT_DECISIONS, target: { connector: "slack", target: "x" }, args: exportDecisionArgs("S1", node(), g), by: "settings" }).refused).toBe("args_invalid");
    expect(r.propose({ id: "x4", kind: EXPORT_DECISIONS, target: NOTION, args: exportDecisionArgs("S1", node(), g).slice(1), by: "settings" }).refused).toBe("args_invalid");
    expect(r.propose({ id: "x5", kind: EXPORT_DECISIONS, target: NOTION, args: exportDecisionArgs("S1", node({ superseded_by: "N2" }), g), by: "settings" }).refused).toBe("args_invalid");
  });
});

describe("승인, 한 번 쓰기, 영수증", () => {
  it("누르면 승인된 인자 그대로 한 번 쓰고, 다시 읽어 같음을 본 뒤 보고한다", async () => {
    const f = fakeNotion();
    const { r, store } = runnerWith(f);
    const n = node();
    r.propose({ id: "x1", kind: EXPORT_DECISIONS, target: NOTION, args: exportDecisionArgs("S1", n, { spaceId: "settings", node: "material" }), by: "worker" });
    const out = await r.approveAndRun({ id: "x1", grade: "settings", session: login, contentHash: r.get("x1")!.contentHash });
    expect(out).toEqual({ state: "reported", done: true, askHuman: false });
    expect(f.writes).toEqual([{ idempotencyKey: exportKey("S1", "N1", NOTION), marker: "S1:N1", spaceId: "S1", node: n, version: nodeVersion(n), connector: "notion_api", target: NOTION.target }]);
    expect(store.peekRecord("x1")!.idempotencyKey).toBe(`S1:N1:notion_api:${NOTION.target}`);
    expect(r.get("x1")!.ref).toBe("page-1");
  });

  it("같은 결정을 새 제안으로 다시 승인해도 바깥에는 하나 (멱등은 쓰는 쪽이 표시로 먼저 찾는다)", async () => {
    const f = fakeNotion();
    const { r } = runnerWith(f);
    for (const id of ["x1", "x2"]) {
      r.propose({ id, kind: EXPORT_DECISIONS, target: NOTION, args: exportDecisionArgs("S1", node(), { spaceId: "settings", node: "material" }), by: "settings" });
      expect((await r.approveAndRun({ id, grade: "settings", session: login, contentHash: r.get(id)!.contentHash })).done).toBe(true);
    }
    expect(f.pages.size).toBe(1);
    expect(f.writes.map((w) => w.idempotencyKey)).toEqual([exportKey("S1", "N1", NOTION), exportKey("S1", "N1", NOTION)]);
  });

  it("승인 뒤 결정이 바뀌면(고침) 승인이 풀리고 옛 승인으로는 안 쓴다", async () => {
    const f = fakeNotion();
    const { r } = runnerWith(f);
    const g = { spaceId: "settings", node: "material" } as const;
    r.propose({ id: "x1", kind: EXPORT_DECISIONS, target: NOTION, args: exportDecisionArgs("S1", node(), g), by: "settings" });
    const old = r.get("x1")!.contentHash;
    r.press({ id: "x1", grade: "settings", session: login, contentHash: old });
    expect(r.revise({ id: "x1", target: NOTION, args: exportDecisionArgs("S1", node({ title: "입구는 앱으로" }), g), by: "worker" }).state).toBe("proposed");
    expect((await r.run("x1", "settings")).refused).toBe("bad_state");
    expect(r.press({ id: "x1", grade: "settings", session: login, contentHash: old }).refused).toBe("content_changed");
    expect(f.writes).toHaveLength(0);
  });

  it("쓰기가 던지면 격리하고, 사람이 다시 보라고 하면 표시로 찾기만 한다 (다시 쓰지 않는다)", async () => {
    const f = fakeNotion();
    // 바깥에는 쓰였는데 답이 끊긴 경우를 흉내 낸다
    const write = async (req: ExportWriteReq) => {
      await f.write(req);
      throw new Error("노션 502");
    };
    const { r } = runnerWith({ write, read: f.read, find: f.find });
    r.propose({ id: "x1", kind: EXPORT_DECISIONS, target: NOTION, args: exportDecisionArgs("S1", node(), { spaceId: "settings", node: "material" }), by: "settings" });
    const out = await r.approveAndRun({ id: "x1", grade: "settings", session: login, contentHash: r.get("x1")!.contentHash });
    expect(out).toEqual({ state: "quarantined", done: false, askHuman: true });
    expect(r.get("x1")!.quarantine!.cause).toBe("throw");
    const again = await r.recheck({ id: "x1", grade: "settings", session: login });
    expect(again.done).toBe(true);
    expect(f.writes).toHaveLength(1);
    expect(f.pages.size).toBe(1);
  });

  it("쓰기가 안 끝나거나 꼴이 다른 답이면 격리", async () => {
    for (const write of [() => never<{ id: string }>(), async () => ({}) as { id: string }, async () => ({ id: 42 }) as unknown as { id: string }]) {
      const f = fakeNotion();
      const { r } = runnerWith({ write, read: f.read });
      r.propose({ id: "x1", kind: EXPORT_DECISIONS, target: NOTION, args: exportDecisionArgs("S1", node(), { spaceId: "settings", node: "material" }), by: "settings" });
      expect((await r.approveAndRun({ id: "x1", grade: "settings", session: login, contentHash: r.get("x1")!.contentHash })).askHuman).toBe(true);
    }
  });

  it("다시 읽은 것이 다르거나 없으면 격리. 디스코드처럼 제목만 읽혀도 같으면 영수증이다", async () => {
    const cases: [ExportReadBack, string][] = [
      [{ found: true, id: "page-1", marker: "S1:N1", title: "다른 제목", status: "확정" }, "quarantined"],
      [{ found: true, id: "page-1", marker: "S2:N1" }, "quarantined"],
      [{ found: true, id: "page-9", marker: "S1:N1", title: "입구는 웹으로" }, "quarantined"],
      [{ found: true, id: "page-1" }, "quarantined"],
      [{ found: false }, "quarantined"],
      [{ found: true, id: "page-1", title: "입구는 웹으로" }, "reported"],
    ];
    for (const [back, want] of cases) {
      const { r } = runnerWith({ write: async () => ({ id: "page-1" }), read: async () => back });
      r.propose({ id: "x1", kind: EXPORT_DECISIONS, target: DISCORD, args: exportDecisionArgs("S1", node(), { spaceId: "settings", node: "material" }), by: "settings" });
      expect((await r.approveAndRun({ id: "x1", grade: "settings", session: login, contentHash: r.get("x1")!.contentHash })).state, JSON.stringify(back)).toBe(want);
    }
  });

  it("일꾼이 낸 제안도 사람이 누르기 전에는 안 쓴다. 일꾼 등급으로는 못 누른다", async () => {
    const f = fakeNotion();
    const { r } = runnerWith(f);
    r.propose({ id: "x1", kind: EXPORT_DECISIONS, target: NOTION, args: exportDecisionArgs("S1", node(), { spaceId: "worker", node: "worker" }), by: "worker" });
    expect((await r.approveAndRun({ id: "x1", grade: "worker", session: login, contentHash: r.get("x1")!.contentHash })).refused).toBe("not_settings_grade");
    expect((await r.run("x1", "worker")).refused).toBe("bad_state");
    expect(f.writes).toHaveLength(0);
    expect(r.book.counts.selfProposals).toBe(1);
  });
});
