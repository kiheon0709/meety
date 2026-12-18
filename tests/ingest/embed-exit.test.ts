// H19: 임베딩 워커를 쓴 프로세스가 스스로 끝나는가.
// 예전 embed.ts는 듣기(message)를 붙이기 전에 unref()를 불렀다. Node 22에서는 message 듣기를 붙이면 워커가 다시 붙잡혀서,
// 워커가 한 번 뜨면 프로세스가 영영 안 끝났다 (채점 판이 다 끝나고도 여섯 시간 떠 있었다).
// 자식 프로세스(embed-exit-child.ts)에서 진짜 배선에 가짜 워커 글을 끼워 본다. 모델을 내려받지 않고 바깥에 나가지 않는다.
// - 아무도 안 기다리는 워커는 프로세스를 붙잡지 않는다 (마지막 답 뒤 몇 초 안에 스스로 끝남)
// - 기다리는 요청(올리는 중이거나 답이 늦어도)은 프로세스가 먼저 끝나지 않고 답까지 받는다
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const TSX = path.join(process.cwd(), "node_modules", ".bin", "tsx");
const CHILD = path.join(__dirname, "embed-exit-child.ts");
const MODELS = fs.mkdtempSync(path.join(os.tmpdir(), "meety-embed-exit-"));
afterAll(() => fs.rmSync(MODELS, { recursive: true, force: true }));

// 마지막 답 뒤에 스스로 끝나기를 기다리는 시간. 넘으면 죽이고 "안 끝남"으로 본다
const AFTER_ANSWER_MS = 5_000;
// 자식 전체의 상한 (tsx 올리기가 부하에서 느릴 수 있어 넉넉히)
const TOTAL_MS = 40_000;

interface Run {
  out: string[];
  code: number | null;
  signal: NodeJS.Signals | null;
  killedBy?: "after_answer" | "total";
  afterAnswerMs?: number;
}

function runChild(mode: string, env: Record<string, string> = {}): Promise<Run> {
  return new Promise((resolve) => {
    const childEnv: NodeJS.ProcessEnv = { ...process.env, GALPI_MODELS_DIR: MODELS, ...env };
    delete childEnv.VITEST;
    const c = spawn(TSX, [CHILD, mode], { env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
    const run: Run = { out: [], code: null, signal: null };
    let buf = "";
    let answeredAt: number | undefined;
    let after: ReturnType<typeof setTimeout> | undefined;
    const total = setTimeout(() => {
      run.killedBy ??= "total";
      c.kill("SIGKILL");
    }, TOTAL_MS);
    c.stdout.on("data", (d: Buffer) => {
      buf += d.toString();
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        run.out.push(line);
        if (line.startsWith("answered") && answeredAt === undefined) {
          answeredAt = Date.now();
          after = setTimeout(() => {
            run.killedBy ??= "after_answer";
            c.kill("SIGKILL");
          }, AFTER_ANSWER_MS);
        }
      }
    });
    c.stderr.on("data", () => undefined);
    c.on("exit", (code, signal) => {
      clearTimeout(total);
      if (after) clearTimeout(after);
      if (answeredAt !== undefined) run.afterAnswerMs = Date.now() - answeredAt;
      run.code = code;
      run.signal = signal;
      resolve(run);
    });
  });
}

describe("임베딩 워커가 프로세스를 붙잡지 않음 (H19)", () => {
  it("올리는 중에 부른 passages가 답을 받고, 그 뒤 프로세스가 스스로 끝난다", async () => {
    const r = await runChild("passages");
    expect(r.out).toContain(`answered 2 384 2`);
    expect(r.killedBy).toBeUndefined();
    expect(r.signal).toBeNull();
    expect(r.code).toBe(0);
    expect(r.out).toContain("exit 0");
    expect(r.afterAnswerMs!).toBeLessThan(AFTER_ANSWER_MS);
  }, 60_000);

  it("겹친 passages 둘과 뒤의 하나가 모두 답을 받고 스스로 끝난다", async () => {
    const r = await runChild("twice");
    expect(r.out).toContain("answered 1 3 2");
    expect(r.killedBy).toBeUndefined();
    expect(r.code).toBe(0);
  }, 60_000);

  it("겹친 passages 가운데 먼저 끝난 것이 워커를 놓아도, 아직 기다리는 것은 답을 받는다 (기다리는 수를 센다)", async () => {
    const r = await runChild("overlap", { STUB_ANSWER_MS: "500", STUB_PER_TEXT: "1" });
    expect(r.out).toContain("answered 1 4");
    expect(r.killedBy).toBeUndefined();
    expect(r.code).toBe(0);
  }, 60_000);

  it("동기 query가 답을 받고, 그 뒤 스스로 끝난다", async () => {
    const r = await runChild("query");
    expect(r.out).toContain("answered 384 1");
    expect(r.killedBy).toBeUndefined();
    expect(r.code).toBe(0);
  }, 60_000);

  it("올리는 중인 워커를 아무도 안 기다리면 바로 끝난다", async () => {
    const r = await runChild("loading", { STUB_READY_MS: "30000" });
    expect(r.out).toContain("answered null");
    expect(r.killedBy).toBeUndefined();
    expect(r.code).toBe(0);
  }, 60_000);

  it("답이 늦어도(올리기 2초, 답 2초) 프로세스가 먼저 끝나지 않고 답을 받는다", async () => {
    const r = await runChild("passages", { STUB_READY_MS: "2000", STUB_ANSWER_MS: "2000" });
    expect(r.out).toContain("answered 2 384 2");
    expect(r.killedBy).toBeUndefined();
    expect(r.code).toBe(0);
  }, 60_000);
});
