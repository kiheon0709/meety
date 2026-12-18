// 개인정보: 내 데이터 내려받기, 목소리 지문 지우기(음성 서버에도 알림), 팀 지우기, 계정 지우기
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, pgReady, resetDb, signUp } from "./pg";

const R = {
  me: () => import("@/app/api/v1/me/route"),
  exportMe: () => import("@/app/api/v1/me/export/route"),
  teams: () => import("@/app/api/v1/teams/route"),
  team: () => import("@/app/api/v1/teams/[teamId]/route"),
  members: () => import("@/app/api/v1/teams/[teamId]/members/route"),
  invites: () => import("@/app/api/v1/teams/[teamId]/invites/route"),
  accept: () => import("@/app/api/v1/invites/[token]/accept/route"),
  voice: () => import("@/app/api/v1/teams/[teamId]/voices/[memberId]/route"),
};

const saved = { voice: process.env.MEETY_VOICE_HTTP_URL, upload: process.env.MEETY_UPLOAD_DIR, token: process.env.VOICE_INTERNAL_TOKEN };
const forgets: { token: string | undefined; body: { teamId: string; memberId: string; name: string } }[] = [];

describe.skipIf(!pgReady)("개인정보 API", () => {
  let voice: http.Server;
  const uploads = fs.mkdtempSync(path.join(os.tmpdir(), "meety-priv-"));
  let ki: { cookie: string };
  let jy: { cookie: string };
  let A: string; // 기헌 팀장, 준영 멤버
  let kiMember: string;
  let jyMember: string;

  beforeAll(async () => {
    await resetDb();
    voice = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        if (req.url === "/internal/forget") forgets.push({ token: req.headers["x-voice-token"] as string | undefined, body: JSON.parse(raw) });
        res.writeHead(200).end("{}");
      });
    });
    await new Promise<void>((r) => voice.listen(0, "127.0.0.1", r));
    process.env.MEETY_VOICE_HTTP_URL = `http://127.0.0.1:${(voice.address() as AddressInfo).port}`;
    process.env.VOICE_INTERNAL_TOKEN = "voice-test-token";
    process.env.MEETY_UPLOAD_DIR = uploads;

    ki = await signUp("priv-ki@example.com", "기헌");
    jy = await signUp("priv-jy@example.com", "준영");
    const t = await call((await R.teams()).POST, { cookie: ki.cookie, body: { name: "개인정보팀" } });
    A = t.json.id;
    const inv = await call((await R.invites()).POST, { cookie: ki.cookie, params: { teamId: A }, body: {} });
    const acc = await call((await R.accept()).POST, { cookie: jy.cookie, params: { token: inv.json.token }, body: { name: "준영" } });
    expect(acc.status).toBe(200);
    const ms = (await call((await R.members()).GET, { cookie: ki.cookie, params: { teamId: A } })).json.items as { id: string; name: string }[];
    kiMember = ms.find((m) => m.name === "기헌")!.id;
    jyMember = ms.find((m) => m.name === "준영")!.id;

    const { seedTeamData } = await import("./fixtures");
    await seedTeamData(A, kiMember, "pv");
    const { saveVoicePrint } = await import("@/server/voices");
    await saveVoicePrint({ teamId: A, memberId: jyMember, name: "준영", model: "ecapa", embedding: Buffer.from([9, 8, 7]), seconds: 6, consentAt: new Date("2026-11-01T00:00:00Z") });
    await saveVoicePrint({ teamId: A, memberId: kiMember, name: "기헌", model: "ecapa", embedding: Buffer.from([1, 2]), seconds: 5, consentAt: new Date() });
  });
  afterAll(async () => {
    voice.close();
    for (const [k, v] of [["MEETY_VOICE_HTTP_URL", saved.voice], ["MEETY_UPLOAD_DIR", saved.upload], ["VOICE_INTERNAL_TOKEN", saved.token]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await (await import("@/server/db")).closeDb();
  });

  it("내 데이터 내려받기: 계정, 멤버 자리, 지문(값 포함), 내 이름 발화만", async () => {
    const r = await call((await R.exportMe()).GET, { cookie: jy.cookie });
    expect(r.status).toBe(200);
    expect(r.json.account).toMatchObject({ email: "priv-jy@example.com", name: "준영" });
    expect(r.json.teams).toHaveLength(1);
    const t = r.json.teams[0];
    expect(t.member).toMatchObject({ id: jyMember, name: "준영", role: "member" });
    expect(t.voicePrint).toMatchObject({ model: "ecapa", seconds: 6, embeddingBase64: Buffer.from([9, 8, 7]).toString("base64") });
    expect(t.utterances.map((u: { text: string }) => u.text)).toEqual(["제가 배포 맡을게요"]); // 기헌 말은 안 들어간다
    expect(JSON.stringify(r.json)).not.toContain("출시는 12월로 하죠");
    expect((await call((await R.exportMe()).GET, {})).status).toBe(401);
  });

  it("목소리 지문 지우기: DB에서 지우고 음성 서버에도 알린다 (열쇠 머리 포함)", async () => {
    forgets.length = 0;
    const r = await call((await R.voice()).DELETE, { method: "DELETE", cookie: ki.cookie, params: { teamId: A, memberId: kiMember } });
    expect(r.status).toBe(204);
    expect(forgets).toEqual([{ token: "voice-test-token", body: { teamId: A, memberId: kiMember, name: "기헌" } }]);
    const { loadVoicePrints } = await import("@/server/voices");
    expect((await loadVoicePrints(A)).map((p) => p.name)).toEqual(["준영"]);
  });

  it("계정 지우기: 비밀번호가 틀리면 403, 유일한 팀장은 409", async () => {
    const bad = await call((await R.me()).DELETE, { method: "DELETE", cookie: jy.cookie, body: { password: "wrong-password" } });
    expect(bad.status).toBe(403);
    const owner = await call((await R.me()).DELETE, { method: "DELETE", cookie: ki.cookie, body: { password: "password123" } });
    expect(owner.status).toBe(409);
    expect(owner.json.error.details).toEqual({ teamId: A });
  });

  it("계정 지우기(멤버): 멤버 자리는 계정 없는 멤버로 남고, 지문은 지워지고, 세션도 끝난다", async () => {
    forgets.length = 0;
    const r = await call((await R.me()).DELETE, { method: "DELETE", cookie: jy.cookie, body: { password: "password123" } });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ deletedTeams: [], leftTeams: [A] });
    expect((await call((await R.me()).GET, { cookie: jy.cookie })).status).toBe(401);
    const { getDb, schema } = await import("@/server/db");
    const { eq } = await import("drizzle-orm");
    const [m] = await getDb().select().from(schema.members).where(eq(schema.members.id, jyMember));
    expect(m).toMatchObject({ name: "준영", userId: null, role: "member" });
    expect(await getDb().select().from(schema.users).where(eq(schema.users.email, "priv-jy@example.com"))).toHaveLength(0);
    expect(await getDb().select().from(schema.authAccounts).where(eq(schema.authAccounts.userId, m.userId ?? "x"))).toHaveLength(0);
    expect(await getDb().select().from(schema.voicePrints).where(eq(schema.voicePrints.memberId, jyMember))).toHaveLength(0);
    expect(forgets.map((f) => f.body.name)).toEqual(["준영"]);
    // 팀의 회의 기록은 팀 것이라 남는다
    expect(await getDb().select().from(schema.meetings).where(eq(schema.meetings.teamId, A))).not.toHaveLength(0);
  });

  it("팀 지우기: 팀장만, 이름을 맞게 적어야, 지우면 표와 올린 파일이 다 없어진다. 다른 팀은 그대로", async () => {
    const other = await signUp("priv-other@example.com", "남");
    const ot = await call((await R.teams()).POST, { cookie: other.cookie, body: { name: "남의팀" } });
    fs.mkdirSync(path.join(uploads, A), { recursive: true });
    fs.writeFileSync(path.join(uploads, A, "dc_x.md"), "자료");
    fs.mkdirSync(path.join(uploads, ot.json.id), { recursive: true });
    fs.writeFileSync(path.join(uploads, ot.json.id, "dc_y.md"), "남의 자료");

    expect((await call((await R.team()).DELETE, { method: "DELETE", cookie: other.cookie, params: { teamId: A }, body: { name: "개인정보팀" } })).status).toBe(404);
    expect((await call((await R.team()).DELETE, { method: "DELETE", cookie: ki.cookie, params: { teamId: A }, body: { name: "틀린 이름" } })).status).toBe(400);
    const r = await call((await R.team()).DELETE, { method: "DELETE", cookie: ki.cookie, params: { teamId: A }, body: { name: "개인정보팀" } });
    expect(r.status).toBe(204);
    const { teamRowCount } = await import("@/server/privacy");
    expect(await teamRowCount(A)).toBe(0);
    expect(fs.existsSync(path.join(uploads, A))).toBe(false);
    expect(fs.existsSync(path.join(uploads, ot.json.id, "dc_y.md"))).toBe(true);
    expect((await call((await R.team()).GET, { cookie: other.cookie, params: { teamId: ot.json.id } })).status).toBe(200);
  });

  it("계정 지우기(혼자인 팀): 팀도 같이 지운다", async () => {
    const solo = await signUp("priv-solo@example.com", "혼자");
    const t = await call((await R.teams()).POST, { cookie: solo.cookie, body: { name: "혼자팀" } });
    const r = await call((await R.me()).DELETE, { method: "DELETE", cookie: solo.cookie, body: { password: "password123" } });
    expect(r.json).toEqual({ deletedTeams: [t.json.id], leftTeams: [] });
    const { teamRowCount } = await import("@/server/privacy");
    expect(await teamRowCount(t.json.id)).toBe(0);
  });
});
