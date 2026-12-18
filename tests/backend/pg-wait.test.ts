// 시험용 Postgres 붙기를 물러나며 다시 하는지 본다 (tests/backend/pg-wait.ts).
// 함께 쓰는 Postgres를 멈추거나 꽉 채우지 않는다: 앞에 작은 TCP 대리를 두고 연결마다 "붙잡고 답 안 함", "Postgres 오류로 답하고 끊음",
// "진짜 Postgres로 넘김"을 고른다. 안 떠 있는 경우는 닫힌 포트로 본다.
import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { pgAvailable, pgReady, TEST_URL } from "./pg";
import { waitForPg } from "./pg-wait";

type Mode = "hold" | "pass" | { code: string };
// 연결마다 그때 고르는 것 (DB가 만들어졌는지 같은 바깥 상태를 보고 고를 때)
type Pick = Mode | (() => Mode);

// Postgres ErrorResponse('E') 한 통: 심각도, 코드, 말
function errorResponse(code: string): Buffer {
  const field = (t: string, v: string) => Buffer.concat([Buffer.from(t), Buffer.from(v), Buffer.from([0])]);
  const body = Buffer.concat([field("S", "FATAL"), field("V", "FATAL"), field("C", code), field("M", `시험 대리: ${code}`), Buffer.from([0])]);
  const head = Buffer.alloc(5);
  head.write("E", 0);
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
}

const servers: net.Server[] = [];
const sockets: net.Socket[] = [];
afterEach(async () => {
  for (const s of sockets.splice(0)) s.destroy();
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

// 연결 차례마다 modes를 따르는 대리 (modes가 다 떨어지면 마지막 것을 계속). 주소는 TEST_URL의 DB 이름을 그대로 둔다
async function proxy(modes: Pick[]): Promise<{ url: string; seen: () => number }> {
  const target = new URL(TEST_URL);
  let n = 0;
  const server = net.createServer((sock) => {
    sockets.push(sock);
    sock.on("error", () => {});
    const pick = modes[Math.min(n++, modes.length - 1)]!;
    const mode = typeof pick === "function" ? pick() : pick;
    if (mode === "hold") return; // 받기만 하고 답하지 않는다 (바쁜 기계에서 연결 시간을 넘기는 것)
    if (mode === "pass") {
      const up = net.connect(Number(target.port || 5432), target.hostname);
      sockets.push(up);
      up.on("error", () => sock.destroy());
      sock.pipe(up).pipe(sock);
      return;
    }
    sock.once("data", () => sock.end(errorResponse(mode.code)));
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = new URL(TEST_URL);
  url.hostname = "127.0.0.1";
  url.port = String((server.address() as net.AddressInfo).port);
  return { url: url.toString(), seen: () => n };
}

async function closedPort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as net.AddressInfo).port;
  await new Promise((r) => s.close(r));
  return port;
}

const quick = { delays: [0, 20, 40, 80, 160, 320], timeoutMs: () => 300 };

describe("시험용 Postgres 붙기 (물러나며 다시)", () => {
  it("Postgres가 안 떠 있으면(연결 거절) 두 번 만에 바로 그만둔다", async () => {
    const r = await waitForPg(`postgres://127.0.0.1:${await closedPort()}/x`);
    expect(r).toMatchObject({ ok: false, attempts: 2, code: "ECONNREFUSED" });
    expect(r.ms).toBeLessThan(2000); // 기본 물러남(0, 250ms)만 쓴다
  });

  it("인증 실패(28P01)처럼 기다려도 안 바뀌는 잘못은 한 번에 그만둔다", async () => {
    const p = await proxy([{ code: "28P01" }]);
    expect(await waitForPg(p.url, quick)).toMatchObject({ ok: false, attempts: 1, code: "28P01" });
  });

  it("끝까지 꽉 차 있으면(53300) 예산 안에서 그만두고 마지막 까닭과 시도 수를 준다", async () => {
    const p = await proxy([{ code: "53300" }]);
    const r = await waitForPg(p.url, { ...quick, budgetMs: 2000 });
    expect(r).toMatchObject({ ok: false, attempts: 6, code: "53300" });
    expect(p.seen()).toBe(6);
    expect(r.ms).toBeLessThan(3000);
  });

  it("DB 만들기가 줄곧 실패하면 시도마다 다시 만들어 보되, 같은 예산과 시도 수 안에서 그만둔다", async () => {
    const p = await proxy([{ code: "3D000" }]);
    let tries = 0;
    const r = await waitForPg(p.url, {
      ...quick,
      budgetMs: 2000,
      ensure: async () => {
        tries++;
        throw new Error("시험: 만들기 연결이 시간을 넘김");
      },
    });
    expect(r).toMatchObject({ ok: false, attempts: 6, code: "3D000" });
    expect(tries).toBe(6); // 옛 길은 첫 실패 뒤로 다시 안 만들어 1이었다
    expect(r.ms).toBeLessThan(3000);
  });

  it("DB를 한 번 만든 뒤로는 다시 만들지 않는다 (만들었다는데 여전히 없으면 예산 안에서 그냥 다시 붙어 본다)", async () => {
    const p = await proxy([{ code: "3D000" }]);
    let tries = 0;
    const r = await waitForPg(p.url, { ...quick, budgetMs: 2000, ensure: async () => (tries++, true) });
    expect(tries).toBe(1);
    expect(r).toMatchObject({ ok: false, code: "3D000" });
  });

  it("기본 물러남은 10초 안팎에서 끝난다 (시간을 넘기는 연결이 이어져도)", async () => {
    const p = await proxy(["hold"]);
    const r = await waitForPg(p.url, { timeoutMs: () => 300 });
    expect(r).toMatchObject({ ok: false, code: "TIMEOUT" });
    expect(r.attempts).toBe(6);
    expect(r.ms).toBeGreaterThanOrEqual(7750); // 0+250+500+1000+2000+4000
    expect(r.ms).toBeLessThan(12_000);
  }, 20_000);

  describe.skipIf(!pgReady)("진짜 Postgres 앞에서", () => {
    it("처음 두 연결이 시간을 넘겨도 물러나 다시 해서 셋째에 붙는다 (옛 pgAvailable은 첫 번에 건너뜀)", async () => {
      const p = await proxy(["hold", "hold", "pass"]);
      expect(await waitForPg(p.url, quick)).toMatchObject({ ok: true, attempts: 3 });
    });

    it("연결이 꽉 차 있거나(53300) 아직 뜨는 중이어도(57P03) 다시 해서 붙는다", async () => {
      const p = await proxy([{ code: "53300" }, { code: "57P03" }, "pass"]);
      expect(await waitForPg(p.url, quick)).toMatchObject({ ok: true, attempts: 3 });
    });

    it("DB가 없으면(3D000) 한 번 만들고 바로 다시 붙는다", async () => {
      const p = await proxy([{ code: "3D000" }, "pass"]);
      const made: string[] = [];
      const r = await waitForPg(p.url, { ...quick, ensure: async (u) => (made.push(u), true) });
      expect(made).toEqual([p.url]);
      expect(r).toMatchObject({ ok: true, attempts: 2 });
    });

    it("DB 만들기가 처음에 실패해도(바쁜 기계) 같은 예산 안에서 다시 만들어 붙는다 (옛 길은 그 파일을 통째로 건너뜀)", async () => {
      let created = false;
      const p = await proxy([() => (created ? "pass" : { code: "3D000" })]);
      let tries = 0;
      const r = await waitForPg(p.url, {
        ...quick,
        ensure: async () => {
          if (++tries === 1) return false; // 첫 만들기는 실패 (연결 시간 넘김 등)
          created = true;
          return true;
        },
      });
      expect(tries).toBe(2);
      expect(r).toMatchObject({ ok: true, attempts: 3 });
    });

    it("pgAvailable도 같은 길로 붙는다 (주소와 물러남을 줄 수 있다)", async () => {
      const p = await proxy(["hold", "pass"]);
      expect(await pgAvailable(p.url, quick)).toBe(true);
    });
  });
});
