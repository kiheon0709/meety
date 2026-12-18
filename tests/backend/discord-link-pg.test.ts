// Discord 서버와 팀 잇기 (connections 표, src/server/discord-link.ts): 팀장만 연결 코드를 만들고, 봇이 그 코드로 잇고, 전부 지우기가 같이 지운다
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pgLinks, readLinkCode } from "../../services/discord/link";
import { call, pgReady, resetDb, signUp } from "./pg";

describe.skipIf(!pgReady)("Discord 연결", () => {
  let owner: { cookie: string };
  let member: { cookie: string };
  let teamA: string;
  let teamB: string;
  const prevSecret = process.env.RT_TICKET_SECRET;

  beforeAll(async () => {
    process.env.RT_TICKET_SECRET = "discord-link-test";
    await resetDb();
    owner = await signUp("dc-owner@example.com", "기헌");
    const teams = (await import("@/app/api/v1/teams/route")).POST;
    teamA = (await call(teams, { cookie: owner.cookie, body: { name: "디스코드팀" } })).json.id;
    teamB = (await call(teams, { cookie: owner.cookie, body: { name: "다른팀" } })).json.id;
    member = await signUp("dc-member@example.com", "준영");
    const inv = await call((await import("@/app/api/v1/teams/[teamId]/invites/route")).POST, { cookie: owner.cookie, params: { teamId: teamA }, body: {} });
    await call((await import("@/app/api/v1/invites/[token]/accept/route")).POST, { cookie: member.cookie, params: { token: inv.json.token }, body: {} });
  });
  afterAll(async () => {
    process.env.RT_TICKET_SECRET = prevSecret;
    await (await import("@/server/db")).closeDb();
  });

  it("팀장만 연결 코드를 만들고, 그 코드는 그 팀을 가리킨다", async () => {
    const route = (await import("@/app/api/v1/teams/[teamId]/integrations/discord/route")).POST;
    const r = await call(route, { cookie: owner.cookie, params: { teamId: teamA } });
    expect(r.status).toBe(200);
    expect(readLinkCode(r.json.code, "discord-link-test")).toBe(teamA);
    expect(new Date(r.json.expiresAt).getTime()).toBeGreaterThan(Date.now() + 25 * 60_000);
    expect((await call(route, { cookie: member.cookie, params: { teamId: teamA } })).status).toBe(403);
  });

  it("봇이 길드를 팀에 잇고, 다른 팀이 같은 길드를 이으면 옮겨 간다", async () => {
    const links = pgLinks();
    expect(await links.team("guild-1")).toBeUndefined();
    await links.set("guild-1", teamA);
    expect(await links.team("guild-1")).toBe(teamA);
    await links.set("guild-1", teamB);
    expect(await links.team("guild-1")).toBe(teamB);
    await links.set("guild-1", teamA);
    await links.set("guild-2", teamB);
    expect(await links.team("guild-1")).toBe(teamA);
    expect(await links.team("guild-2")).toBe(teamB);
  });

  it("설정 화면: 이어졌나와 초대 주소 (앱 ID가 없으면 봇 토큰 앞 조각에서, 둘 다 없으면 숨김)", async () => {
    const { discordInviteUrl } = await import("@/server/discord-link");
    const route = (await import("@/app/api/v1/teams/[teamId]/integrations/discord/route")).GET;
    const r = await call(route, { cookie: member.cookie, params: { teamId: teamA } });
    expect(r.status).toBe(200);
    expect(r.json.linked).toBe(true); // 위에서 guild-1을 teamA에 이었다
    const fakeToken = `${Buffer.from("1570843297444798535").toString("base64")}.xxxx.yyyy`;
    expect(discordInviteUrl({ DISCORD_BOT_TOKEN: fakeToken })).toBe("https://discord.com/oauth2/authorize?client_id=1570843297444798535&scope=bot%20applications.commands&permissions=36703232");
    expect(discordInviteUrl({ DISCORD_APP_ID: "1234567890123456789" })).toContain("client_id=1234567890123456789");
    expect(discordInviteUrl({})).toBeNull();
    expect(discordInviteUrl({ DISCORD_BOT_TOKEN: "엉터리" })).toBeNull();
  });

  it("베타 팀 시간: Discord 봇이 여는 길(assertCanStartMeeting, prepareLiveStart)도 팀 누계를 본다", async () => {
    const prev = process.env.MEETY_TEAM_MAX_MINUTES;
    const prevStore = process.env.MEETY_STORE;
    process.env.MEETY_TEAM_MAX_MINUTES = "10";
    process.env.MEETY_STORE = "postgres"; // 작업자가 RT_STORE=postgres면 이렇게 맞춘다 (worker.ts)
    try {
      const { getDb, schema } = await import("@/server/db");
      const { eq } = await import("drizzle-orm");
      const { assertCanStartMeeting } = await import("@/server/usage");
      const { prepareLiveStart } = await import("@/server/live-store");
      const { joinFailText } = await import("../../services/discord/text");
      // 6분 썼으면 열 수 있고, 두뇌에 남은 4분을 넘긴다
      await getDb().update(schema.teams).set({ liveSecondsUsed: 360 }).where(eq(schema.teams.id, teamB));
      await assertCanStartMeeting(teamB);
      const b: { spaceId: string; title: string; secondsLeft?: number } = { spaceId: teamB, title: "Discord 일반", secondsLeft: 9999 };
      await prepareLiveStart(b, { preload: false });
      expect(b.secondsLeft).toBe(240);
      // 10분을 다 쓰면 거절, 봇은 웹과 같은 말로 알린다
      await getDb().update(schema.teams).set({ liveSecondsUsed: 600 }).where(eq(schema.teams.id, teamB));
      const err = await assertCanStartMeeting(teamB).then(() => null, (e: unknown) => e);
      expect(joinFailText(err)).toBe("미티가 들어가지 못했어요. 베타 시간을 다 썼어요. 베타는 팀마다 회의를 모두 합쳐 10분까지예요.");
    } finally {
      if (prev === undefined) delete process.env.MEETY_TEAM_MAX_MINUTES;
      else process.env.MEETY_TEAM_MAX_MINUTES = prev;
      if (prevStore === undefined) delete process.env.MEETY_STORE;
      else process.env.MEETY_STORE = prevStore;
    }
  });

  it("전부 지우기가 그 팀의 Discord 연결을 지운다 (다른 팀 것은 그대로)", async () => {
    await (await import("@/server/retention")).purgeTeamData(teamA);
    const links = pgLinks();
    expect(await links.team("guild-1")).toBeUndefined();
    expect(await links.team("guild-2")).toBe(teamB);
  });
});
