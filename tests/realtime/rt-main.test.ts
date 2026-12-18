// 작업자는 명령 하나로 뜬다. 그 명령은 컨테이너 CMD(services/realtime/Dockerfile)에 있고, 이 시험은 그 줄을 읽어 그대로 띄운다.
// 단위 시험이 startRtServer를 바로 불러서 맨 위 await(CJS 변환) 버그를 못 잡은 적이 있어, 실제 명령을 띄워 본다
//
// 옛 명령(node_modules/.bin/tsx나 npx tsx)은 감싸개였다: tsx(감싸는 node) → node(main.ts를 실제로 돌리는 작업자).
// tsx는 SIGTERM을 받으면 30ms 동안 자식이 같은 신호를 받았다는 IPC 알림을 기다리고, 없으면 자식에게 SIGTERM을 넘긴 뒤
// 다시 30ms를 기다린다. 그 안에 알림이 안 오면 자식을 SIGKILL하고 143(128+15)으로 끝났다 (tsx 4 cli의 relaySignals, H13).
// 바쁜 작업자는 폰 옮기기, 임대 놓기, 기록 마저 쓰기를 못 하고 죽었다.
// 지금 명령은 node --import tsx services/realtime/main.ts 다. tsx는 불러오기 고리(loader)로만 붙고 감싸는 프로세스가 없어서,
// 컨테이너가 보낸 SIGTERM을 작업자 프로세스가 바로 받는다. 그래서 시험은 띄운 프로세스가 곧 작업자인지(pid가 같은지)를 먼저 본다.
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// Dockerfile의 마지막 CMD ["..", ".."] 줄 (HEALTHCHECK ... CMD 는 줄 머리가 CMD가 아니라 안 걸린다)
function startCommand(dockerfile = readFileSync(path.join(process.cwd(), "services/realtime/Dockerfile"), "utf8")): string[] {
  const lines = dockerfile.split("\n").filter((l) => /^CMD\s*\[/.test(l));
  const last = lines.at(-1);
  if (!last) throw new Error("Dockerfile에 CMD [..] 줄이 없어요");
  return JSON.parse(last.replace(/^CMD\s*/, "")) as string[];
}

const freePort = () =>
  new Promise<number>((r) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => r(p));
    });
  });

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

let child: ChildProcess | undefined;
let worker: number | undefined;
afterEach(() => {
  // 시험이 중간에 깨져도 작업자가 남지 않게 (멈춰 둔 작업자는 깨운 뒤 끝낸다)
  for (const pid of [worker, child?.pid]) {
    if (!pid || !alive(pid)) continue;
    try {
      process.kill(pid, "SIGCONT");
      process.kill(pid, "SIGKILL");
    } catch {
      // 이미 끝났다
    }
  }
  child = undefined;
  worker = undefined;
});

function run(env: Record<string, string | undefined>) {
  const [cmd, ...args] = startCommand();
  // RT_WORKER_ID를 비워야 작업자 이름이 rt-<pid>-... 로 찍혀 작업자 pid를 알 수 있다
  child = spawn(cmd!, args, { cwd: process.cwd(), env: { ...process.env, RT_STORE: "memory", RT_BRAIN: undefined, RT_TICKET_SECRET: undefined, RT_INTERNAL_TOKEN: undefined, RT_WORKER_ID: undefined, ...env } as NodeJS.ProcessEnv });
  let out = "";
  child.stdout!.on("data", (d) => (out += d));
  child.stderr!.on("data", (d) => (out += d));
  const ended = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => child!.on("exit", (code, signal) => r({ code, signal })));
  const exit = ended.then((e) => e.code);
  return { out: () => out, exit, ended };
}

// /health가 답할 때까지 기다리고, 작업자가 찍은 이름(rt-<pid>-...)에서 main.ts를 돌리는 프로세스의 pid를 꺼낸다
async function startHealthy(port: number) {
  const p = run({ RT_PORT: String(port), RT_TICKET_SECRET: "s", RT_INTERNAL_TOKEN: "it" });
  let ok = false;
  for (let i = 0; i < 150 && !ok; i++) {
    ok = await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok, () => false);
    if (!ok) await new Promise((r) => setTimeout(r, 100));
  }
  expect(ok, p.out()).toBe(true);
  expect(p.out()).toContain("두뇌 local");
  const m = p.out().match(/실시간 작업자 rt-(\d+)-/);
  expect(m, p.out()).toBeTruthy();
  worker = Number(m![1]);
  // 띄운 프로세스가 곧 작업자다: 사이에 신호를 넘겨 주는(그리고 시간이 지나면 죽이는) 감싸개가 없다
  expect(worker, `시작 명령 ${startCommand().join(" ")}`).toBe(child!.pid);
  return p;
}

describe("작업자 실행 명령", () => {
  it("시작 명령은 감싸개 없이 node가 main.ts를 바로 돌린다", () => {
    expect(startCommand()).toEqual(["node", "--import", "tsx", "services/realtime/main.ts"]);
    expect(startCommand('HEALTHCHECK CMD node -e "x"\nCMD ["a", "b"]\n')).toEqual(["a", "b"]);
  });

  it("기본(두뇌 같은 프로세스)으로 뜨고 /health에 답하고, 시작 명령에 SIGTERM이면 0으로 내린다", async () => {
    const p = await startHealthy(await freePort());
    child!.kill("SIGTERM");
    expect(await p.ended, p.out()).toEqual({ code: 0, signal: null });
    expect(alive(worker!)).toBe(false);
  }, 30_000);

  it("필수 설정이 없으면 이유를 찍고 1로 끝난다", async () => {
    const p = run({ RT_PORT: String(await freePort()) });
    expect(await p.exit).toBe(1);
    expect(p.out()).toContain("RT_TICKET_SECRET이 필요해요");
  }, 30_000);

  // H13을 고친 것을 본다: 바쁜 작업자도 시작 명령에 온 SIGTERM을 스스로 받아 내리기를 마치고 0으로 끝난다.
  // 작업자를 SIGSTOP으로 멈춰 바쁜 작업자를 흉내 낸다. 옛 감싸개(tsx cli)는 60ms 뒤 작업자를 SIGKILL하고 143으로 끝났다.
  // 2초를 멈춰 둔다 (옛 감싸개의 60ms 창보다 훨씬 길다). 그동안 아무도 작업자를 죽이지 않아야 하고, 깨우면 미뤄 둔 SIGTERM으로 내린다.
  it("바쁜 작업자도 시작 명령에 온 SIGTERM을 스스로 받아 내리기를 마치고 0으로 끝난다", async () => {
    const p = await startHealthy(await freePort());
    process.kill(worker!, "SIGSTOP");
    child!.kill("SIGTERM");
    const early = await Promise.race([p.ended, new Promise<null>((r) => setTimeout(() => r(null), 2_000))]);
    expect(early, p.out()).toBeNull(); // 멈춘 동안 누가 죽이지 않았다
    process.kill(worker!, "SIGCONT");
    expect(await p.ended, p.out()).toEqual({ code: 0, signal: null });
    expect(alive(worker!)).toBe(false);
  }, 40_000);
});
