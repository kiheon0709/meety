import { describe, expect, it } from "vitest";
import { bannerOf } from "@/components/live-ui/device";
import { initState } from "@/components/live/state";

describe("회의 중 연결, 소리 안내", () => {
  const on = { ...initState("mid"), conn: { voice: "on", brain: "on", mic: "on" } } as ReturnType<typeof initState>;
  const ok = { online: true, soundBlocked: false };
  it("다 괜찮으면 안내 없음", () => expect(bannerOf(on, ok)).toBeNull());
  it("인터넷이 끊긴 것이 가장 먼저", () => {
    const b = bannerOf({ ...on, conn: { ...on.conn, voice: "error" } }, { online: false, soundBlocked: true });
    expect(b?.text).toMatch(/인터넷/);
  });
  it("연결이 끊기면 다시 붙는 중", () => expect(bannerOf({ ...on, conn: { ...on.conn, brain: "error" } }, ok)?.text).toMatch(/다시 붙는 중/));
  it("마이크가 꺼지면 허용 안내", () => expect(bannerOf({ ...on, conn: { ...on.conn, mic: "error" } }, ok)?.text).toMatch(/마이크/));
  it("소리가 멈추면 소리 켜기 버튼", () => expect(bannerOf(on, { online: true, soundBlocked: true })?.action).toBe("sound"));
  it("처음 붙는 중", () => expect(bannerOf({ ...on, conn: { ...on.conn, voice: "connecting" } }, ok)?.tone).toBe("info"));
  it("회의가 끝났으면 안내 없음", () => expect(bannerOf({ ...on, phase: "ended", conn: { ...on.conn, voice: "error" } }, ok)).toBeNull());
});
