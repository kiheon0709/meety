// 사람이 한 번 돌리는 것: 노션 원격 MCP 서버에 미티를 OAuth 클라이언트로 등록(동적 등록, RFC 7591)하고
// 나온 client_id를 .env.local에 넣으라고 알려 준다. 코드가 저절로 등록하지 않는다(바깥 서비스에 무언가를 만드는 일).
// 서비스 전체에 한 번 한다(팀마다가 아니다). 그 뒤 각 팀이 설정의 "노션 연결하기"로 자기 노션을 허락하고, 토큰은 팀마다 따로 저장된다.
//   DEMO_PUBLIC_URL=https://내서버 npx tsx scripts/notion-register.ts   (돌아올 주소: APP_URL·DEMO_PUBLIC_URL + 개발용 둘)
//   npx tsx scripts/notion-register.ts https://내주소/api/integrations/notion/callback …   (주소를 직접)
//   --write-env <파일>   나온 줄을 그 파일에 넣는다 (있던 NOTION_MCP_CLIENT_ID 줄은 바꾼다). 값은 화면에 안 찍는다
// 노션은 등록 하나에 돌아올 주소 여럿을 받는다. 앱은 APP_URL에 맞는 주소 하나를 쓴다(NOTION_REDIRECT).
import fs from "node:fs";
import { discover } from "../src/lib/integrations/oauth";
import { safeFetch } from "../src/lib/integrations/http";
import { NOTION_MCP_URL } from "../src/lib/integrations/notion";

const CALLBACK = "/api/integrations/notion/callback";
const DEV_ORIGINS = ["https://localhost:3443", "http://localhost:3100"];
// 서버 주소는 환경변수에서 (앱이 돌아올 주소를 만드는 APP_URL과 같은 값이어야 한다 — src/lib/integrations/notion.ts NOTION_REDIRECT)
const serverOrigins = () => [process.env.APP_URL, process.env.DEMO_PUBLIC_URL].filter((u): u is string => !!u && /^https:\/\//.test(u)).map((u) => u.replace(/\/$/, ""));

async function main() {
  const args = process.argv.slice(2);
  const wi = args.indexOf("--write-env");
  const envFile = wi >= 0 ? args.splice(wi, 2)[1] : null;
  const origins = [...new Set([...serverOrigins(), ...DEV_ORIGINS])];
  if (!args.length && !serverOrigins().length) console.log("APP_URL·DEMO_PUBLIC_URL(https)이 없어 개발용 주소만 등록해요. 서버 주소도 넣으려면 DEMO_PUBLIC_URL=https://… 를 붙여 다시 돌리세요.");
  const redirects = args.length ? args : origins.map((o) => o + CALLBACK);
  const as = await discover("notion", NOTION_MCP_URL);
  if (!as.registration_endpoint) throw new Error("이 서버는 동적 등록을 안 받아요. 노션 개발자 화면에서 직접 등록해 주세요.");
  const r = await safeFetch("notion", as.registration_endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "미티", redirect_uris: redirects, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }),
  });
  const j = (await r.json().catch(() => ({}))) as { client_id?: string; redirect_uris?: string[]; error?: string; error_description?: string };
  if (!r.ok || !j.client_id) throw new Error(`등록 실패 (${r.status}) ${j.error ?? ""} ${j.error_description ?? ""}`.trim());
  const line = `NOTION_MCP_CLIENT_ID=${j.client_id}`;
  const got = j.redirect_uris ?? redirects;
  console.log(`등록됐어요. 받은 돌아올 주소 ${got.length}개:\n${got.map((u) => "  " + u).join("\n")}`);
  if (envFile) {
    const prev = fs.existsSync(envFile) ? fs.readFileSync(envFile, "utf8") : "";
    const rest = prev.split("\n").filter((l) => !/^\s*NOTION_MCP_CLIENT_ID\s*=/.test(l));
    while (rest.length && rest[rest.length - 1] === "") rest.pop();
    fs.writeFileSync(envFile, [...rest, line, ""].join("\n"), { mode: 0o600 });
    console.log(`${envFile}에 NOTION_MCP_CLIENT_ID를 넣었어요. 앱을 다시 켜 주세요.`);
  } else {
    console.log(`.env.local에 이 줄을 넣고 앱을 다시 켜 주세요:\n${line}`);
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
