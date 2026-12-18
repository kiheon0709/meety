import { bad, body, ok, withMeeting, type Ctx } from "@/lib/live/http";
import { onSpeakerNamed } from "@/lib/live/meeting";

export const dynamic = "force-dynamic";

// 임시 화자에 이름이 붙음 (음성 서버 speaker_named: 화면에서 "화자 1은 준영"으로 고침, 회의 중 목소리 등록). body { temp: "화자 N", name }
// 앞 마디도 그 사람 말로 바꾼다. 회의 뒤 고치기는 5번 /api/v1/.../speakers
export async function POST(req: Request, ctx: Ctx) {
  return withMeeting(req, ctx, async (m) => {
    const b = await body<{ temp?: unknown; name?: unknown }>(req);
    const temp = typeof b?.temp === "string" ? b.temp : "";
    const name = typeof b?.name === "string" ? b.name.trim() : "";
    if (!/^화자 \d{1,2}$/.test(temp) || !name || name.length > 40) return bad("temp(화자 N)·name이 필요해요");
    return ok({ renamed: onSpeakerNamed(m, temp, name) });
  });
}
