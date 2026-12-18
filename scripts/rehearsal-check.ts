// 로컬 배포 리허설 확인: 띄운 웹(기본 http://localhost:3205)에 밖에서 HTTP로만 붙어 흐름 하나를 끝까지 돈다.
//   npx tsx scripts/rehearsal-check.ts [--base http://localhost:3205] [--no-live]
// 1) /api/health와 보안 머리 2) 가입 3) 팀 4) 회의 잡기 5) 회의 시작(잡은 회의 이어받기) 6) 말 세 마디 7) 끝내기
// 8) 정리가 done이 될 때까지 기다리기 9) 결과와 사용량 10) 내 데이터 내려받기, 계정 지우기
// 모델은 진짜다 (회의 하나에 몇 센트). --no-live면 5~9를 건너뛴다.
const arg = (k: string) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const BASE = arg("--base") ?? "http://localhost:3205";
const LIVE = !process.argv.includes("--no-live");
let cookie = "";
const t0 = Date.now();
const step = (s: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`);

type Json = ReturnType<typeof JSON.parse>;
async function req(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<{ status: number; json: Json; headers: Headers }> {
  const r = await fetch(BASE + path, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), origin: BASE, ...extra },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = r.headers.getSetCookie?.() ?? [];
  if (set.length) cookie = set.map((c) => c.split(";")[0]).join("; ");
  const text = await r.text();
  let json: Json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: r.status, json, headers: r.headers };
}
function must(ok: unknown, what: string, detail?: unknown): asserts ok {
  if (!ok) {
    console.error(`실패: ${what}`, detail === undefined ? "" : JSON.stringify(detail).slice(0, 400));
    process.exit(1);
  }
}

async function main() {
  const h = await req("GET", "/api/health");
  step(`health ${h.status} ${JSON.stringify(h.json)}`);
  must(h.status === 200 && h.json.checks.postgres === "ok", "health", h.json);
  const home = await fetch(BASE + "/");
  const csp = home.headers.get("content-security-policy");
  step(`보안 머리: CSP ${csp ? "있음" : "없음"}, HSTS ${home.headers.get("strict-transport-security") ? "있음" : "없음"}, X-Powered-By ${home.headers.get("x-powered-by") ?? "없음"}`);
  must(csp && csp.includes("frame-ancestors 'none'") && !home.headers.get("x-powered-by"), "보안 머리");

  const email = `rehearsal-${Date.now()}@example.com`;
  const su = await req("POST", "/api/auth/sign-up/email", { email, password: "rehearsal-pass-1", name: "리허설" });
  must(su.status === 200 && cookie.includes("session_token"), "가입", su.json);
  step("가입, 세션 쿠키 받음");
  const t = await req("POST", "/api/v1/teams", { name: "리허설팀" });
  must(t.status === 201, "팀 만들기", t.json);
  const teamId: string = t.json.id;
  const mt = await req("POST", `/api/v1/teams/${teamId}/meetings`, { title: "리허설 회의" });
  must(mt.status === 201 && mt.json.status === "planned", "회의 잡기", mt.json);
  const meetingId: string = mt.json.id;
  step(`팀 ${teamId}, 회의 ${meetingId} (planned)`);

  if (LIVE) {
    const st = await req("POST", "/api/live/start", { spaceId: teamId, meetingId, title: "리허설 회의", agenda: [{ title: "출시 날짜", expected: ["날짜"] }], intensity: "low", participants: ["기헌", "준영"] });
    must(st.status === 200 && st.json.meetingId === meetingId, "회의 시작 (잡은 회의 이어받기)", st.json);
    const key = { "x-live-token": st.json.controlToken as string };
    step("회의 시작: live");
    const lines: [string, string][] = [
      ["기헌", "출시는 12월 첫 주 금요일로 하죠."],
      ["준영", "좋아요, 12월 첫 주 금요일로 해요."],
      ["준영", "배포 준비는 제가 다음 주까지 맡을게요."],
    ];
    for (const [i, [speaker, text]] of lines.entries()) {
      const u = await req("POST", `/api/live/${meetingId}/utterance`, { id: i + 1, t0: i * 4, t1: i * 4 + 3, text, speaker }, key);
      must(u.status < 300, "말 보내기", u.json);
    }
    step("말 세 마디 보냄");
    const end = await req("POST", `/api/live/${meetingId}/end`, {}, key);
    must(end.status === 200, "끝내기", end.json);
    step(`끝냄 (정리할 회의 ${end.json.sessionId})`);
    let s = "";
    for (let i = 0; i < 180; i++) {
      s = (await req("GET", `/api/v1/teams/${teamId}/meetings/${meetingId}/status`)).json.status;
      if (s === "done" || s === "error") break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    step(`정리 상태 ${s}`);
    must(s === "done", "정리 끝 (done)", s);
    const res = await req("GET", `/api/v1/teams/${teamId}/meetings/${meetingId}/result`);
    must(res.status === 200, "결과", res.json);
    step(`결과: 한 줄 "${res.json.oneLine}", 결정 ${res.json.decisions.length}개, 할 일 ${res.json.actions.length}개, 비용 $${res.json.usage?.totalCostUsd ?? "?"}`);
    const us = await req("GET", `/api/v1/teams/${teamId}/usage`);
    step(`팀 사용량 ${JSON.stringify(us.json).slice(0, 240)}`);
  }

  const ex = await req("GET", "/api/v1/me/export");
  must(ex.status === 200 && ex.json.account.email === email, "내 데이터 내려받기", ex.json);
  step(`내 데이터 내려받기: 팀 ${ex.json.teams.length}개`);
  const del = await req("DELETE", "/api/v1/me", { password: "rehearsal-pass-1" });
  must(del.status === 200 && del.json.deletedTeams.includes(teamId), "계정 지우기", del.json);
  const after = await req("GET", "/api/v1/me");
  must(after.status === 401, "지운 뒤 세션 끝", after.status);
  step("계정 지우기: 혼자인 팀도 지워짐, 세션 끝");
  step("리허설 흐름 끝까지 됨");
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
