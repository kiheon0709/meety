// 시험용 Postgres에 붙을 수 있는지 본다. 한 번 못 붙었다고 바로 건너뛰지 않고, 물러나며(0, 250, 500, 1000, 2000, 4000ms) 10초 안팎까지 다시 해 본다.
// 기계가 바쁘거나(연결 시간 넘김) Postgres가 잠깐 막힐 때(53300 연결이 꽉 참, 57P03 아직 뜨는 중) 백엔드 시험 파일이 통째로 조용히 건너뛰어지던 것을 막는다.
// Postgres가 아예 안 떠 있으면(연결 거절이 두 번 잇따르면) 바로 그만둔다. 그래서 Postgres 없는 npm test가 파일마다 10초씩 늘지 않는다.
// DB가 없으면(3D000) 만들고(ensure) 바로 다시 붙는다. 만들기가 실패하면 같은 시도 수와 예산 안에서 다음 시도 때 다시 만든다.
import { Client } from "pg";

export type PgWait = { ok: boolean; attempts: number; ms: number; code?: string; message?: string };

export type PgWaitOpts = {
  delays?: readonly number[]; // 시도 앞에 기다릴 시간. 길이가 시도 수의 끝이다
  budgetMs?: number; // 모두 합쳐 이만큼 넘으면 새 시도를 안 한다
  timeoutMs?: (attempt: number) => number; // 시도마다 연결 시간 한도
  ensure?: (url: string) => Promise<boolean>; // DB가 없을 때 만든다
};

export const PG_WAIT_DELAYS = [0, 250, 500, 1000, 2000, 4000] as const;
const PG_WAIT_BUDGET_MS = 10_000;
// 처음은 옛 한도(1.5초) 그대로, 다시 할수록 넉넉히 (바쁜 기계에서 한도 자체가 짧았던 경우)
const defaultTimeout = (attempt: number) => Math.min(4000, 1500 * 2 ** Math.max(0, attempt - 1));

// 기다려도 안 바뀌는 잘못: 주소를 못 찾음, 인증 실패, 권한 없음
const FATAL = new Set(["ENOTFOUND", "EAI_AGAIN", "28P01", "28000", "42501"]);

function codeOf(e: unknown): string {
  const x = e as { code?: unknown; message?: unknown } | undefined;
  if (typeof x?.code === "string" && x.code) return x.code;
  const msg = typeof x?.message === "string" ? x.message : String(e);
  return /timeout/i.test(msg) ? "TIMEOUT" : "ERROR";
}

async function tryOnce(url: string, timeoutMs: number): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
  const c = new Client({ connectionString: url, connectionTimeoutMillis: timeoutMs });
  // 연결이 끊긴 뒤 늦게 오는 error 이벤트가 처리 안 된 오류로 번지지 않게
  c.on("error", () => {});
  try {
    await c.connect();
    await c.query("select 1");
    return { ok: true };
  } catch (e) {
    return { ok: false, code: codeOf(e), message: e instanceof Error ? e.message : String(e) };
  } finally {
    await c.end().catch(() => {});
  }
}

export async function waitForPg(url: string, opts: PgWaitOpts = {}): Promise<PgWait> {
  const delays = opts.delays ?? PG_WAIT_DELAYS;
  const budget = opts.budgetMs ?? PG_WAIT_BUDGET_MS;
  const timeoutOf = opts.timeoutMs ?? defaultTimeout;
  const t0 = Date.now();
  let attempts = 0;
  let refused = 0;
  let ensured = false;
  let last: { code: string; message: string } | undefined;
  for (let i = 0; i < delays.length; i++) {
    const wait = delays[i]!;
    const left = budget - (Date.now() - t0);
    if (i > 0 && left - wait <= 0) break;
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    attempts++;
    const r = await tryOnce(url, Math.max(250, Math.min(timeoutOf(attempts), budget - (Date.now() - t0))));
    if (r.ok) return { ok: true, attempts, ms: Date.now() - t0 };
    last = r;
    if (FATAL.has(r.code)) break;
    if (r.code === "ECONNREFUSED") {
      if (++refused >= 2) break; // 안 떠 있다
      continue;
    }
    refused = 0;
    if (r.code === "3D000" && !ensured && opts.ensure) {
      // DB를 만들었으면 같은 자리 기다림으로 다시 (만든 한 번은 시도 수 끝에 안 센다).
      // 만들기가 실패하면(바쁜 기계에서 만들기 연결이 시간을 넘김 등) 다음 시도에서 또 3D000이 오면 다시 만든다.
      // 시도 수와 예산은 그대로라 끝없이 돌지 않는다. 예전에는 실패해도 만든 셈 쳐서 그 파일을 통째로 건너뛰었다
      if (await opts.ensure(url).catch(() => false)) {
        ensured = true;
        i--;
      }
    }
  }
  return { ok: false, attempts, ms: Date.now() - t0, code: last?.code, message: last?.message };
}
