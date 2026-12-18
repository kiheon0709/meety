// 첫 행동 종류: 승인된 결정 내보내기 (docs/pipeline/target.md 8절 "바깥 행동"의 마지막 줄, 10절 A2).
// 오늘의 src/lib/integrations/export.ts(사람이 확인한 결정을 노션 결정 DB와 디스코드로)를 행동 기계의 종류 하나로 적은 것이다.
// 이 물결에서는 export.ts를 바꾸지도 부르지도 않는다. 바깥에 쓰는 함수(write)와 다시 읽는 함수(read, find)는 부르는 쪽이 넣는다.
// export.ts에서는 꼴(type)만 가져온다. 꼴 가져오기는 실행될 때 지워지므로 이 파일을 불러와도 export.ts는 실리지 않는다.
//
// 제안의 내용: 결정 하나와 쓸 곳 하나. 인자는 팀(spaceId), 노드 id, 제목, 본문, 상태, 바뀐 곳(superseded_by)이고 값마다 출처 등급이 붙는다.
//   쓸 곳(노션 data source, 디스코드 웹훅)은 인자가 아니라 설정의 허용 목록에서 고른 대상이다.
//   카드 글은 이 인자에서만 만든다. 승인 뒤 시도할 때도 데이터베이스를 다시 읽지 않고 승인된 인자로 쓴다 (본 것과 쓴 것이 같게).
// 영수증: 바깥이 돌려준 id(노션 페이지 id, 디스코드 메시지 id). 다시 읽어 표시(meety_node_id에 심는 "팀:노드")와 제목과 상태가
//   승인된 것과 같아야 영수증 읽음이다.
// 멱등: 열쇠는 export.ts의 exports.idempotency_key와 같은 "팀:노드:커넥터:대상"이다. 쓰는 쪽은 이 열쇠와 표시로
//   만들기 전에 먼저 찾는다 (오늘 notionTarget이 하는 것). 기계는 시도를 한 번만 하고, 결과를 모르면 다시 쓰지 않고 격리한다.
import crypto from "node:crypto";
import type { ExportNode } from "@/lib/integrations/export";
import type { ActionArg, ActionKind, ApprovedRecord, Grade, ReceiptRead, TargetRef } from "../types";

export const EXPORT_DECISIONS = "export_decisions";
export const EXPORT_CONNECTORS = ["notion_api", "discord"] as const;
export type ExportConnector = (typeof EXPORT_CONNECTORS)[number];

// 인자 이름과 카드에 보이는 차례
const FIELDS = ["spaceId", "nodeId", "title", "body", "status", "supersededBy"] as const;
type Field = (typeof FIELDS)[number];
const EXPORTABLE = new Set(["agreed", "superseded", "withdrawn"]); // export.ts exportableDecisions와 같다. 제안 상태는 안 내보낸다

// export.ts의 STATUS_LABEL, statusText와 같아야 한다 (tests/actions/export-decisions.test.ts가 본다)
const STATUS_LABEL: Record<string, string> = { agreed: "확정", superseded: "바뀜", withdrawn: "철회" };
export function exportStatusText(status: string, supersededBy: string | null): string {
  return status === "superseded" && supersededBy ? `바뀜 → ${supersededBy}` : (STATUS_LABEL[status] ?? status);
}

// export.ts의 nodeVersion과 같은 식이다 (시험이 견준다)
export function exportVersion(n: Pick<ExportNode, "type" | "title" | "body" | "status" | "superseded_by">): string {
  return crypto.createHash("sha1").update([n.type, n.title, n.body, n.status, n.superseded_by ?? ""].join("\u0000")).digest("hex").slice(0, 12);
}

export const exportMarker = (spaceId: string, nodeId: string) => `${spaceId}:${nodeId}`;
export const exportKey = (spaceId: string, nodeId: string, t: TargetRef) => `${spaceId}:${nodeId}:${t.connector}:${t.target}`;

// 카드에 보이는 출처 이름
const GRADE_LABEL: Record<Grade, string> = { settings: "화면", caller_now: "부른 사람", meeting_talk: "회의 말", material: "자료", outside: "바깥 글", self: "미티", worker: "일꾼", timer: "타이머" };

// 결정 하나를 제안 인자로. 등급은 부르는 쪽이 정한다 (기본값을 두지 않는다: 인자마다 출처가 꼭 붙게)
export function exportDecisionArgs(spaceId: string, node: ExportNode, grades: { spaceId: Grade; node: Grade }): ActionArg[] {
  const g = (f: Field): Grade => (f === "spaceId" ? grades.spaceId : grades.node);
  const value: Record<Field, string> = { spaceId, nodeId: node.id, title: node.title, body: node.body, status: node.status, supersededBy: node.superseded_by ?? "" };
  return FIELDS.map((name) => ({ name, value: value[name], grade: g(name) }));
}

function readArgs(args: readonly ActionArg[]): Record<Field, string> | null {
  if (args.length !== FIELDS.length) return null;
  const out = {} as Record<Field, string>;
  for (let i = 0; i < FIELDS.length; i++) {
    const a = args[i];
    if (!a || a.name !== FIELDS[i] || typeof a.value !== "string") return null;
    out[FIELDS[i]] = a.value;
  }
  return out;
}

const nodeOf = (v: Record<Field, string>): ExportNode => ({ id: v.nodeId, type: "decision", title: v.title, body: v.body, status: v.status, superseded_by: v.supersededBy || null });

// 바깥에 쓰는 요청. 부르는 쪽이 export.ts의 대상(push)이나 가짜로 받는다
export interface ExportWriteReq {
  idempotencyKey: string;
  marker: string; // 노션 meety_node_id에 심는 표시
  spaceId: string;
  node: ExportNode;
  version: string;
  connector: ExportConnector;
  target: string;
}
export type ExportWriter = (req: ExportWriteReq) => Promise<{ id: string; url?: string; created?: boolean }>;

// 다시 읽은 것. 읽을 수 있었던 칸만 채운다 (디스코드 웹훅은 표시 칸이 없어서 제목만 올 수 있다)
export type ExportReadBack = { found: false } | { found: true; id: string; marker?: string; title?: string; status?: string };
export type ExportReader = (req: { connector: ExportConnector; target: string; ref: string; marker: string }) => Promise<ExportReadBack>;
export type ExportFinder = (req: { connector: ExportConnector; target: string; marker: string; idempotencyKey: string }) => Promise<ExportReadBack>;

function matches(back: ExportReadBack, ref: string | null, v: Record<Field, string>): ReceiptRead {
  if (!back || typeof back !== "object" || back.found !== true) return { found: false };
  if (typeof back.id !== "string" || !back.id) return { found: false };
  const want = { marker: exportMarker(v.spaceId, v.nodeId), title: v.title, status: exportStatusText(v.status, v.supersededBy || null) };
  // 표시나 제목 가운데 하나는 읽혀야 한다. 읽힌 칸은 모두 같아야 한다
  const some = back.marker !== undefined || back.title !== undefined;
  const same = (back.marker === undefined || back.marker === want.marker) && (back.title === undefined || back.title === want.title) && (back.status === undefined || back.status === want.status);
  return { found: true, ref: back.id, matches: some && same && (ref === null || back.id === ref) };
}

export interface ExportDecisionsDeps {
  write: ExportWriter;
  read: ExportReader;
  find?: ExportFinder;
}

// 종류 하나를 만든다. 모듈을 불러오는 것만으로는 아무것도 안 돈다
export function exportDecisionsKind(deps: ExportDecisionsDeps): ActionKind {
  const kind: ActionKind = {
    kind: EXPORT_DECISIONS,
    validate(target, args) {
      if (!(EXPORT_CONNECTORS as readonly string[]).includes(target.connector)) return "connector";
      const v = readArgs(args);
      if (!v) return "args";
      if (!v.spaceId || !v.nodeId || !v.title) return "empty";
      if (!EXPORTABLE.has(v.status)) return "status";
      if (v.status !== "superseded" && v.supersededBy) return "superseded";
      return null;
    },
    describe(target, args) {
      const v = readArgs(args);
      if (!v) throw new Error("args");
      const where = target.connector === "notion_api" ? `노션 결정 DB (${target.target})` : `디스코드 (${target.target})`;
      const src = (f: Field) => GRADE_LABEL[args[FIELDS.indexOf(f)].grade];
      return [
        `결정 내보내기: ${where}`,
        `제목: ${v.title} (출처: ${src("title")})`,
        `내용: ${v.body} (출처: ${src("body")})`,
        `상태: ${exportStatusText(v.status, v.supersededBy || null)} (출처: ${src("status")})`,
        `팀: ${v.spaceId} (출처: ${src("spaceId")}), 결정: ${v.nodeId} (출처: ${src("nodeId")})`,
      ].join("\n");
    },
    idempotencyKey(target, args) {
      const v = readArgs(args);
      return v ? exportKey(v.spaceId, v.nodeId, target) : "";
    },
    async attempt(rec: ApprovedRecord) {
      const v = readArgs(rec.args);
      if (!v) throw new Error("args");
      const node = nodeOf(v);
      const r = await deps.write({
        idempotencyKey: rec.idempotencyKey,
        marker: exportMarker(v.spaceId, v.nodeId),
        spaceId: v.spaceId,
        node,
        version: exportVersion(node),
        connector: rec.target.connector as ExportConnector,
        target: rec.target.target,
      });
      // 꼴이 다른 답은 그대로 넘긴다. 기계가 애매한 답으로 보고 격리한다
      return { ref: r && typeof r === "object" && typeof r.id === "string" ? r.id : (undefined as unknown as string) };
    },
    async readReceipt(ref: string, rec: ApprovedRecord) {
      const v = readArgs(rec.args);
      if (!v) throw new Error("args");
      const back = await deps.read({ connector: rec.target.connector as ExportConnector, target: rec.target.target, ref, marker: exportMarker(v.spaceId, v.nodeId) });
      return matches(back, ref, v);
    },
  };
  const find = deps.find;
  if (find) {
    kind.findReceipt = async (rec: ApprovedRecord) => {
      const v = readArgs(rec.args);
      if (!v) throw new Error("args");
      const back = await find({ connector: rec.target.connector as ExportConnector, target: rec.target.target, marker: exportMarker(v.spaceId, v.nodeId), idempotencyKey: rec.idempotencyKey });
      return matches(back, null, v);
    };
  }
  return kind;
}
