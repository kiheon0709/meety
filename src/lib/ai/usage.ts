// 팀별 모델 사용량 남기기. 호출에 usage({ teamId })를 넘기면 성공한 호출마다 한 줄을 남긴다(모델, 회사, 토큰, 비용).
// 기본으로는 MEETY_STORE=postgres일 때 src/server/usage.ts recordUsage로 usage_events 표에 쓴다(팀 한 달 한도가 이 표를 센다).
// 남기기가 실패해도 모델 호출은 실패시키지 않는다. 기다리지도 않는다(회의 중 지연을 늘리지 않게). 시험은 flushUsage()로 기다린다.
// 회의 끝 정리(post-meeting.ts)와 자료 올리기(docs.ts)는 자기가 따로 남기니 usage를 넘기지 않는다(두 번 세지 않게).
import type { Provider } from "./types";

export type UsageKind = "live_model" | "post_meeting" | "briefing" | "ask" | "doc_extract";

export interface UsageTag {
  teamId: string;
  meetingId?: string | null;
  kind?: UsageKind; // 기본 live_model
}

export interface UsageRow {
  teamId: string;
  meetingId: string | null;
  kind: UsageKind;
  model: string; // catalog id, OpenRouter면 실제 회사를 붙인다 (예: or:deepseek-v4.1-flash@Together)
  provider: Provider | undefined;
  inputTokens: number; // 캐시 읽기·쓰기 포함
  outputTokens: number;
  costUsd: number;
}

export type UsageSink = (row: UsageRow) => Promise<void>;

// 기본: Postgres 저장소일 때만 usage_events에 쓴다 (SQLite 판엔 사용량 표가 없다)
const defaultSink: UsageSink = async (row) => {
  if (process.env.MEETY_STORE !== "postgres") return;
  const { recordUsage } = await import("../../server/usage");
  await recordUsage({ teamId: row.teamId, meetingId: row.meetingId, kind: row.kind, model: row.model, inputTokens: row.inputTokens, outputTokens: row.outputTokens, costUsd: row.costUsd });
};

let sink: UsageSink = defaultSink;
export function setUsageSink(fn: UsageSink | null) {
  sink = fn ?? defaultSink;
}

const pending = new Set<Promise<void>>();
let failures = 0;
export function usageFailures(): number {
  return failures;
}

export function noteUsage(tag: UsageTag, stat: { model: string; modelId?: string; provider?: Provider; servedBy?: string; input: number; output: number; cacheRead: number; cacheWrite: number; cost: number; abandoned?: { estCostUsd: number }[] }): void {
  const row: UsageRow = {
    teamId: tag.teamId,
    meetingId: tag.meetingId ?? null,
    kind: tag.kind ?? "live_model",
    model: `${stat.modelId ?? stat.model}${stat.servedBy ? `@${stat.servedBy}` : ""}`,
    provider: stat.provider,
    inputTokens: stat.input + stat.cacheRead + stat.cacheWrite,
    outputTokens: stat.output,
    // 헤지에서 끊은 쪽 어림 값도 더한다 (회사가 청구할 수 있는 위쪽 값)
    costUsd: Math.max(0, stat.cost + (stat.abandoned ?? []).reduce((a, x) => a + x.estCostUsd, 0)),
  };
  const p = sink(row)
    .catch((e) => {
      failures++;
      console.error(`[usage] 팀 ${row.teamId} 사용량 남기기 실패: ${e instanceof Error ? e.message : e}`);
    })
    .finally(() => pending.delete(p));
  pending.add(p);
}

// 남기는 중인 것을 다 기다린다 (시험, 서버 끄기 전)
export async function flushUsage(): Promise<void> {
  while (pending.size) await Promise.all([...pending]);
}
