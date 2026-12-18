// 화면이 데이터를 얻는 곳은 여기 한 곳이다. 브라우저(클라이언트 컴포넌트)에서 쓰는 판.
// 서버 컴포넌트는 "@/lib/client-api/server"의 serverApi()를 쓴다 (쿠키를 실어야 해서).
// 기본은 목업, NEXT_PUBLIC_API=real 이면 실제 /api/v1. 타입은 백엔드 계약(src/server/api-contract.ts) 그대로.
import { API_MODE } from "./http";
import { mockApi, mockAuth } from "./mock";
import { makeRealApi, makeRealAuth } from "./real";

export type * from "./contract";
export { ApiFail, NotFound, API_MODE, quotaText, rateText, failText } from "./http";
export type { Api, Auth } from "./mock";
export { TEAM_ID as DEMO_TEAM_ID } from "./mock-data";

const browserFetch = (path: string, init?: RequestInit) => fetch(path, { credentials: "same-origin", cache: "no-store", ...init });
// 로그인이 풀렸으면 지금 화면을 기억하고 로그인으로
const toLogin = () => {
  // 세션이 끝난 경우라 화면 상태를 다 버리고 새로 여는 게 맞다
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  if (typeof location !== "undefined") location.assign(`/login?next=${encodeURIComponent(location.pathname + location.search)}`);
};

export const api = API_MODE === "real" ? makeRealApi(browserFetch, toLogin) : mockApi;
export const auth = API_MODE === "real" ? makeRealAuth(browserFetch) : mockAuth;
