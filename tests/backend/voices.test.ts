import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pgReady, resetDb } from "./pg";

describe.skipIf(!pgReady)("목소리 지문 저장소", () => {
  beforeAll(async () => {
    await resetDb();
    const { getDb, schema } = await import("@/server/db");
    await getDb().insert(schema.teams).values([{ id: "tm_a", name: "A" }, { id: "tm_b", name: "B" }]);
    await getDb().insert(schema.members).values([{ id: "m_a", teamId: "tm_a", name: "기헌" }, { id: "m_b", teamId: "tm_b", name: "준영" }]);
  });
  afterAll(async () => (await import("@/server/db")).closeDb());

  const emb = Buffer.from(new Float32Array([0.1, 0.2, 0.3]).buffer);

  it("동의 시각 없으면 저장 안 됨", async () => {
    const { saveVoicePrint } = await import("@/server/voices");
    await expect(saveVoicePrint({ teamId: "tm_a", memberId: "m_a", name: "기헌", model: "ecapa", embedding: emb, consentAt: undefined as unknown as Date })).rejects.toMatchObject({ code: "validation" });
    // 표 자체도 consent_at not null
    const { getDb, schema } = await import("@/server/db");
    await expect(getDb().insert(schema.voicePrints).values({ teamId: "tm_a", memberId: "m_a", name: "x", model: "x", embedding: emb, consentAt: null as unknown as Date })).rejects.toThrow();
  });

  it("다른 팀 멤버 자리에는 못 넣음", async () => {
    const { saveVoicePrint } = await import("@/server/voices");
    await expect(saveVoicePrint({ teamId: "tm_a", memberId: "m_b", name: "준영", model: "ecapa", embedding: emb, consentAt: new Date() })).rejects.toMatchObject({ code: "not_found" });
  });

  it("저장, 다시 저장(덮어씀), 팀별 읽기, 지우기", async () => {
    const { saveVoicePrint, loadVoicePrints, voiceStatuses, deleteVoicePrint } = await import("@/server/voices");
    await saveVoicePrint({ teamId: "tm_a", memberId: "m_a", name: "기헌", model: "ecapa", embedding: emb, seconds: 5, consentAt: new Date() });
    await saveVoicePrint({ teamId: "tm_a", memberId: "m_a", name: "기헌", model: "ecapa2", embedding: emb, seconds: 6, consentAt: new Date() });
    const a = await loadVoicePrints("tm_a");
    expect(a).toHaveLength(1);
    expect(a[0].model).toBe("ecapa2");
    expect(new Float32Array(new Uint8Array(a[0].embedding).buffer)[1]).toBeCloseTo(0.2);
    expect(await loadVoicePrints("tm_b")).toHaveLength(0);
    expect((await voiceStatuses("tm_a")).get("m_a")?.seconds).toBe(6);
    expect(await deleteVoicePrint("tm_b", "m_a")).toBe(false);
    expect(await deleteVoicePrint("tm_a", "m_a")).toBe(true);
    expect(await loadVoicePrints("tm_a")).toHaveLength(0);
  });
});
