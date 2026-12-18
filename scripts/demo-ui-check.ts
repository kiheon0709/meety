// npm run demo 확인: 노트북 브라우저로 사람이 하는 것처럼 화면을 누른다. 마이크 대신 녹음을 흘린다(크롬 가짜 마이크가 wav를 읽음).
//   로그인 → 팀 홈 → 새 회의(제목, 안건) → 회의 시작 → 회의 들어가기 → 녹음 동안 듣기 → 끝내기 → 회의 뒤 결과
//   --signup 이면 로그인 대신 새로 가입하고 팀을 만든다 (이메일 ui-check-<시각>@meety.demo, 비밀번호는 아무 데도 안 남김)
//   --full (--signup과 같이): 팀 기본값(참여도 3) → 팀원 하나 초대(따로 쓰는 브라우저, 가입 후 초대 수락) → 회의 → 팀원이 "같이 보기"로 같이 들어옴
//           → 말로 끝 → 결과 → 임시 화자 하나를 그 팀원으로 고침 → 사용량 화면. 화면에 단추가 없는 것(기본값 저장, 초대 수락, 화자 고치기)은 그 화면 안에서 API로
// 헤드리스 크롬(새 임시 프로필, 쓰는 사람 크롬과 상관없음). 화면 사진과 글을 --out에 남긴다. 비밀번호는 찍지 않는다.
//   npx tsx scripts/demo-ui-check.ts --base http://localhost:3207 (--account <{"email","password"} 파일> --team sp_jlinufaz | --signup) --wav <16k wav> [--listen 60] [--out 폴더]
// 바탕: scripts/screens/e2e-live.ts (6번)
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const argv = process.argv.slice(2);
const opt = (k: string, d?: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const APP = opt("base", "http://localhost:3207")!;
let TEAM = opt("team", "sp_jlinufaz")!;
const SIGNUP = argv.includes("--signup");
const FULL = SIGNUP && argv.includes("--full");
const WAV = opt("wav")!;
const LISTEN = Number(opt("listen", "60"));
const OUT = opt("out", path.join(os.tmpdir(), `meety-demo-ui-${Date.now()}`))!;
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const stamp = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
type Msg = { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: unknown };

async function main() {
  const acc = SIGNUP
    ? { email: `ui-check-${Date.now()}@meety.demo`, password: `pw-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}` }
    : (JSON.parse(fs.readFileSync(opt("account")!, "utf8")) as { email: string; password: string });
  if (!WAV || !fs.existsSync(WAV)) throw new Error("--wav 필요");
  fs.mkdirSync(OUT, { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "demo-ui-"));
  const debugPort = 9300 + Math.floor(Math.random() * 500);
  const chrome = spawn(
    CHROME,
    [
      "--headless=new",
      "--no-first-run",
      // 맥에서는 오디오 서비스가 샌드박스 안이라 가짜 마이크 파일을 못 읽어 조용함만 들어온다 (11/10 확인). 이 시험용 크롬만 오디오를 브라우저 안에서
      "--disable-features=AudioServiceOutOfProcess",
      "--use-fake-ui-for-media-stream", // 마이크 허용 창을 자동으로 허용
      "--use-fake-device-for-media-stream",
      `--use-file-for-fake-audio-capture=${path.resolve(WAV)}%noloop`, // 마이크 = 이 녹음
      "--autoplay-policy=no-user-gesture-required",
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  const devtools = `http://127.0.0.1:${debugPort}`; // 이 맥 안의 시험용 크롬 (밖으로 나가지 않음)
  let ver: { webSocketDebuggerUrl: string } | undefined;
  for (let i = 0; i < 60 && !ver; i++) {
    try {
      ver = (await (await fetch(`${devtools}/json/version`)).json()) as typeof ver;
    } catch {
      await sleep(200);
    }
  }
  if (!ver) throw new Error("크롬을 못 켰어요");
  const ws = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let seq = 0;
  const pending = new Map<number, (m: Msg) => void>();
  const errors: string[] = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data)) as Msg;
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)!(m);
      pending.delete(m.id);
    } else if (m.method === "Runtime.exceptionThrown") {
      const d = (m.params as { exceptionDetails: { text: string; exception?: { description?: string } } }).exceptionDetails;
      errors.push(`${stamp()} ${(d.exception?.description ?? d.text).slice(0, 200)}`);
    } else if (m.method === "Network.responseReceived") {
      const r = (m.params as { response: { url: string; status: number } }).response;
      if (r.status >= 400) errors.push(`${stamp()} http ${r.status} ${r.url.replace(/token=[^&]+/, "token=…").slice(0, 160)}`);
    } else if (m.method === "Network.webSocketCreated") {
      errors.push(`${stamp()} ws 열기 ${String((m.params as { url: string }).url).slice(0, 120)}`);
    } else if (m.method === "Network.webSocketFrameReceived" || m.method === "Network.webSocketFrameSent") {
      const d = String((m.params as { response: { payloadData: string; opcode: number } }).response.payloadData);
      if (d.startsWith("{") && /"type":"(hello|ready|error)"/.test(d)) errors.push(`${stamp()} ws ${m.method.endsWith("Sent") ? "보냄" : "받음"} ${d.replace(/"(ticket|resume)":"[^"]+"/g, '"$1":"…"').slice(0, 160)}`);
    } else if (m.method === "Network.webSocketClosed" || m.method === "Network.webSocketFrameError") {
      errors.push(`${stamp()} ${m.method === "Network.webSocketClosed" ? "ws 닫힘" : "ws 오류 " + String((m.params as { errorMessage?: string }).errorMessage ?? "")}`);
    } else if (m.method === "Log.entryAdded") {
      const e = (m.params as { entry: { level: string; text: string; url?: string } }).entry;
      if (e.level === "error") errors.push(`${stamp()} log ${e.text.slice(0, 200)}`);
    } else if (m.method === "Runtime.consoleAPICalled" && (m.params as { type: string }).type === "error") {
      errors.push(`${stamp()} console.error ${JSON.stringify((m.params as { args: unknown[] }).args).slice(0, 200)}`);
    }
  };
  const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string) =>
    new Promise<Record<string, unknown>>((res, rej) => {
      const id = ++seq;
      pending.set(id, (m) => (m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result ?? {})));
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  let n = 0;
  // 탭 하나(브라우저 문맥 하나)의 도구. 팀원 폰은 따로 문맥(쿠키 따로)
  const openTab = async (name: string, browserContextId?: string) => {
    const { targetId } = (await send("Target.createTarget", { url: "about:blank", ...(browserContextId ? { browserContextId } : {}) })) as { targetId: string };
    const { sessionId: sid } = (await send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
    await send("Page.enable", {}, sid);
    await send("Runtime.enable", {}, sid);
    await send("Log.enable", {}, sid); // CSP 위반, 네트워크 오류 같은 브라우저 기록
    await send("Network.enable", {}, sid); // 4xx, 5xx 응답과 WebSocket을 주소와 같이
    await send("Emulation.setDeviceMetricsOverride", browserContextId ? { width: 390, height: 844, deviceScaleFactor: 1, mobile: true } : { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false }, sid);
    const evalv = async (expression: string) => ((await send("Runtime.evaluate", { expression, returnByValue: true, userGesture: true, awaitPromise: true }, sid)) as { result?: { value?: unknown } }).result?.value;
    const text = async () => String(await evalv("document.body.innerText.replace(/\\s+/g,' ')"));
    const shot = async (label: string) => {
      const s = (await send("Page.captureScreenshot", { format: "png" }, sid)) as { data: string };
      fs.writeFileSync(path.join(OUT, `${String(++n).padStart(2, "0")}-${name}-${label}.png`), Buffer.from(s.data, "base64"));
      console.log(`${stamp()} [${name} ${label}] ${String(await evalv("location.pathname"))} ${(await text()).slice(0, 220)}`);
    };
    const waitFor = async (expr: string, sec: number) => {
      for (let i = 0; i < sec * 2; i++) {
        if (await evalv(expr)) return true;
        await sleep(500);
      }
      return false;
    };
    const go = async (p: string) => {
      await send("Page.navigate", { url: APP + p }, sid);
      await waitFor("document.readyState==='complete'", 60);
      await sleep(1200);
    };
    // 리액트 입력칸에 값 넣기 (네이티브 setter + input 이벤트)
    const fill = (selector: string, value: string) =>
      evalv(
        `(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)return false;const set=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set;set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event('input',{bubbles:true}));return true})()`,
      );
    const click = (label: string) => evalv(`(()=>{const b=[...document.querySelectorAll('button,a')].filter(x=>x.textContent.trim().includes(${JSON.stringify(label)})).at(-1);b?.click();return !!b})()`);
    // 그 화면의 로그인으로 API 부르기 (같은 쿠키)
    const api = async (method: string, p: string, body?: unknown) =>
      (await evalv(
        `fetch(${JSON.stringify(p)},{method:${JSON.stringify(method)},headers:{'content-type':'application/json'},${body === undefined ? "" : `body:${JSON.stringify(JSON.stringify(body))}`}}).then(async r=>({status:r.status,json:await r.json().catch(()=>null)}))`,
      )) as { status: number; json: Record<string, unknown> | null };
    const reload = async () => {
      await send("Page.reload", {}, sid);
      await waitFor("document.readyState==='complete'", 60);
      await sleep(1500);
    };
    return { sid, evalv, text, shot, waitFor, go, fill, click, api, reload };
  };
  const host = await openTab("host");
  const { evalv, text, shot, waitFor, go, fill, click } = host;
  const sid = host.sid;
  const must = (ok: unknown, what: string) => {
    if (!ok) throw new Error(`실패: ${what}`);
  };
  const checks: [string, boolean][] = [];
  const check = (what: string, ok: boolean) => (checks.push([what, ok]), console.log(`${stamp()} 확인 ${ok ? "됨" : "안 됨"}: ${what}`));

  if (SIGNUP) {
    // 1. 가입 → 팀 만들기
    await go("/signup");
    must(await fill('input[name="name"]', "확인용"), "이름 칸");
    must(await fill('input[type="email"]', acc.email), "이메일 칸");
    must(await fill('input[type="password"]', acc.password), "비밀번호 칸");
    must(await click("가입하기"), "가입하기 단추");
    if (!(await waitFor("location.pathname.startsWith('/onboarding') || location.pathname.startsWith('/t')", 20))) {
      await shot("signup-fail");
      if (errors.length) console.log(errors.slice(-10).join("\n"));
      must(false, "가입 뒤 팀 만들기 화면으로");
    }
    await sleep(1500);
    await shot("after-signup");
    must(await fill('input[name="team"]', "확인용 팀"), "팀 이름 칸");
    must(await click("팀 만들기"), "팀 만들기 단추");
    must(await waitFor("/^\\/t\\/[^/]+$/.test(location.pathname)", 20), "팀 홈으로");
    TEAM = String(await evalv("location.pathname.split('/')[2]"));
    console.log(`${stamp()} 가입 ${acc.email}, 팀 ${TEAM}`);
  } else {
    // 1. 로그인
    await go("/login");
    must(await fill('input[type="email"]', acc.email), "이메일 칸");
    must(await fill('input[type="password"]', acc.password), "비밀번호 칸");
    must(await click("로그인"), "로그인 단추");
    must(await waitFor("location.pathname.startsWith('/t')", 20), "로그인 뒤 팀으로");
    await sleep(1500);
    await shot("after-login");
  }
  // 2. 팀 홈
  await go(`/t/${TEAM}`);
  await shot("team-home");
  let member: Awaited<ReturnType<typeof openTab>> | null = null;
  let memberId = "";
  if (FULL) {
    // 2-1. 팀 기본값: 참여도 3 (설정 화면이 쓰는 같은 API)
    const d = await host.api("PATCH", `/api/v1/teams/${TEAM}`, { meety: { participation: 3 } });
    check("팀 기본값 저장 (참여도 3)", d.status === 200);
    await go(`/t/${TEAM}/settings/meety`);
    await shot("settings-meety");
    // 2-2. 팀원 초대: 따로 쓰는 브라우저에서 가입하고 초대 수락
    const inv = await host.api("POST", `/api/v1/teams/${TEAM}/invites`, {});
    const token = String(inv.json?.token ?? "");
    must(inv.status === 201 && token, "초대 만들기");
    const { browserContextId } = (await send("Target.createBrowserContext", {})) as { browserContextId: string };
    member = await openTab("member", browserContextId);
    await member.go("/signup");
    must(await member.fill('input[name="name"]', "준영"), "팀원 이름 칸");
    must(await member.fill('input[type="email"]', `ui-member-${Date.now()}@meety.demo`), "팀원 이메일 칸");
    must(await member.fill('input[type="password"]', `pw-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`), "팀원 비밀번호 칸");
    must(await member.click("가입하기"), "팀원 가입하기");
    must(await member.waitFor("location.pathname.startsWith('/onboarding') || location.pathname.startsWith('/t')", 20), "팀원 가입 뒤");
    const acc2 = await member.api("POST", `/api/v1/invites/${token}/accept`, { name: "준영" });
    check("팀원 초대 수락", acc2.status === 200);
    const ms = await host.api("GET", `/api/v1/teams/${TEAM}/members`);
    memberId = String(((ms.json?.items as { id: string; name: string }[]) ?? []).find((x) => x.name === "준영")?.id ?? "");
  }
  // 3. 회의 준비
  must(await click("새 회의"), "새 회의 단추");
  must(await waitFor("location.pathname.endsWith('/meetings/new')", 20), "회의 준비 화면");
  await sleep(1200);
  must(await fill('input[placeholder^="예: 배포"]', "아침 체험 회의"), "회의 제목 칸");
  must(await fill('input[placeholder="안건"]', "시연 영상 순서"), "안건 칸");
  await shot("prep");
  if (FULL) {
    const pd = await host.api("GET", `/api/v1/teams/${TEAM}/meetings/prep-defaults`);
    const prep = pd.json?.prep as { participation?: number; participants?: string[] } | undefined;
    check("새 회의 기본값에 팀 기본값(참여도 3)과 팀원(준영)", prep?.participation === 3 && !!prep?.participants?.includes("준영"));
  }
  // 4. 회의 시작 (가짜 마이크 허용)
  must(await click("회의 시작"), "회의 시작 단추");
  must(await waitFor("/\\/meetings\\/[^/]+\\/live/.test(location.pathname)", 30), "회의 중 화면으로");
  await sleep(1500);
  const meetingId = String(await evalv("location.pathname.split('/')[4]"));
  await shot("live-gate");
  if (await evalv("document.body.innerText.includes('회의 들어가기')")) must(await click("회의 들어가기"), "회의 들어가기");
  if (member) {
    // 팀원 폰: 같이 보기
    await sleep(3000);
    await member.go(`/t/${TEAM}/meetings/${meetingId}/watch`);
    await member.shot("watch");
  }
  // 5. 녹음 동안 듣기 (10초마다 사진)
  let saw = "";
  for (let s = 0; s < LISTEN; s += 10) {
    await sleep(10_000);
    await shot(`live-${s + 10}s`);
    saw += await text();
    if (member && s === 20) {
      await member.shot("watch-30s");
      const mt = await member.text();
      // 폰 화면은 지금 한 줄 자막만 보이고 받아쓰기는 아래 "받아쓰기" 탭 안에 있다
      await member.click("받아쓰기");
      await sleep(800);
      await member.shot("watch-transcript");
      check("팀원 폰에 받아쓰기가 보임", /시연|디스코드|영상/.test(await member.text()));
      check("팀원 폰은 멤버로 붙음 (끝내기 단추 없음)", !/끝내기/.test(mt));
    }
  }
  // 6. 끝내기 → 정리 → 결과 (녹음 끝의 "오늘은 여기까지"로 미티가 먼저 끝냈으면 이미 결과 화면이다)
  const resultPath = `/t/${TEAM}/meetings/${meetingId}`;
  if (!(await evalv(`location.pathname === ${JSON.stringify(resultPath)}`))) {
    must(await click("끝내기"), "끝내기 단추");
    await sleep(800);
    await click("끝내고 정리하기");
  } else console.log(`${stamp()} 회의가 말로 먼저 끝났어요`);
  must(await waitFor(`location.pathname === ${JSON.stringify(resultPath)}`, 60), "회의 뒤 화면으로");
  await sleep(2000);
  await shot("after-end");
  let done = false;
  for (let i = 0; i < 12 && !done; i++) {
    done = Boolean(await evalv("!document.body.innerText.includes('정리하는 중') && !document.body.innerText.includes('정리 중')"));
    if (!done) {
      await sleep(15_000);
      await send("Page.reload", {}, sid);
      await waitFor("document.readyState==='complete'", 60);
      await sleep(1500);
    }
  }
  await shot("result");
  console.log(`${stamp()} 회의 ${meetingId}, 정리 끝 ${done}, 회의 중 화면에 미티 말이 보였나 ${/미티/.test(saw)}`);
  if (FULL && member) {
    // 임시 화자 고치기: 목소리를 등록 안 했으니 말이 "화자 N"으로 적혀 있다. 첫 임시 화자를 준영으로 (팀원 화면 로그인으로)
    const sp = await member.api("GET", `/api/v1/teams/${TEAM}/meetings/${meetingId}/speakers`);
    const items = (sp.json?.items as { label: string; temp: boolean; count: number }[]) ?? [];
    console.log(`${stamp()} 화자: ${items.map((x) => `${x.label}(${x.temp ? "임시" : "등록"}, ${x.count})`).join(", ")}`);
    const temp = items.find((x) => x.temp);
    check("결과에 임시 화자가 있음", !!temp);
    if (temp) {
      const fix = await member.api("POST", `/api/v1/teams/${TEAM}/meetings/${meetingId}/speakers`, { label: temp.label, memberId });
      check(`임시 화자 "${temp.label}"을 준영으로 고침`, fix.status === 200);
      const u = await member.api("GET", `/api/v1/teams/${TEAM}/meetings/${meetingId}/utterances`);
      const us = (u.json?.items as { speaker: string; speakerLabel: string | null }[]) ?? [];
      check("고친 발화가 준영으로", us.some((x) => x.speaker === "준영" && x.speakerLabel === temp.label));
      await host.reload();
      await shot("result-after-speaker");
    }
    // 사용량 화면
    await go(`/t/${TEAM}/settings/usage`);
    await shot("usage");
    const us2 = await host.api("GET", `/api/v1/teams/${TEAM}/usage`);
    const byMeeting = (us2.json?.byMeeting as { meetingId: string }[]) ?? [];
    check("사용량에 이 회의가 있음", byMeeting.some((x) => x.meetingId === meetingId));
    console.log(`${stamp()} 사용량 쓰임별: ${JSON.stringify(us2.json?.byRole ?? null).slice(0, 200)}`);
    const bad = checks.filter(([, ok]) => !ok);
    console.log(`확인 ${checks.length - bad.length}/${checks.length}${bad.length ? `, 안 된 것: ${bad.map(([w]) => w).join(" / ")}` : ""}`);
    if (bad.length) done = false;
  }
  if (errors.length) console.log(`화면 기록 ${errors.length}개:\n${errors.slice(0, 20).join("\n")}`);
  console.log(`사진: ${OUT}`);
  ws.close();
  chrome.kill();
  await sleep(500);
  fs.rmSync(profile, { recursive: true, force: true });
  process.exit(done ? 0 : 1);
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
