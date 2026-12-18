// 서버 컴포넌트용 판. 실제 모드면 들어온 요청의 쿠키를 실어 같은 서버의 /api/v1을 부른다.
// 401이면 로그인으로 보낸다.
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { API_MODE } from "./http";
import { mockApi, type Api } from "./mock";
import { makeRealApi } from "./real";

export { ApiFail, NotFound, quotaText, rateText, failText } from "./http";
export type * from "./contract";

// redirectOn401: false면 로그인이 안 됐을 때 로그인으로 보내지 않고 ApiFail(401)을 던진다 (초대 받기처럼 로그인 없이 여는 화면)
export async function serverApi(opts: { redirectOn401?: boolean } = {}): Promise<Api> {
  if (API_MODE !== "real") return mockApi;
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
  const cookie = h.get("cookie") ?? "";
  // MEETY_INTERNAL_URL: 서버 화면이 자기 API를 부를 주소 (컨테이너 안 http://127.0.0.1:3000). 없으면 들어온 주소(Host).
  // 컨테이너는 밖 포트(리허설 3305)나 공개 도메인을 안에서 못 부르거나 밖으로 돌아 나가서 이미지 기본값으로 둔다 (Dockerfile)
  const origin = process.env.MEETY_INTERNAL_URL || `${proto}://${host}`;
  return makeRealApi((path, init) => fetch(origin + path, { ...init, cache: "no-store", headers: { ...(init?.headers as Record<string, string>), cookie } }), () => {
    if (opts.redirectOn401 !== false) redirect("/login");
  });
}
