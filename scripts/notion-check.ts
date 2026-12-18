// 노션 연결을 켜기 전에 확인 (로그인·허락은 안 한다. 노션 인가 주소에 들어가 보고 돌아오는 상태만 본다. client id 값은 안 찍는다)
//   1) 이 서버의 돌아올 주소(APP_URL + /api/integrations/notion/callback)가 등록돼 있나: 등록됐으면 노션 허락 화면으로 302, 아니면 400
//   2) --cimd: client id 대신 이 서버의 공개 클라이언트 설명 주소(…/client-metadata)를 쓸 수 있나 (허락 화면 이름을 "미티"로 띄우는 길)
//   set -a; . ./.env.local; set +a; npx tsx scripts/notion-check.ts [--cimd]
import crypto from "node:crypto";
import { discover } from "../src/lib/integrations/oauth";
import { NOTION_CLIENT_METADATA_PATH, NOTION_MCP_URL, NOTION_REDIRECT } from "../src/lib/integrations/notion";

async function tryAuthorize(endpoint: string, clientId: string, redirect: string): Promise<string> {
  const u = new URL(endpoint);
  const v = crypto.randomBytes(32).toString("base64url");
  u.search = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirect, code_challenge: crypto.createHash("sha256").update(v).digest("base64url"), code_challenge_method: "S256", state: "check", resource: NOTION_MCP_URL }).toString();
  const r = await fetch(u, { redirect: "manual" });
  if (r.status >= 300 && r.status < 400) return `${r.status} → ${new URL(r.headers.get("location") ?? "", u).host} (됨)`;
  const j = (await r.json().catch(() => ({}))) as { error_description?: string };
  return `${r.status} ${j.error_description ?? ""} (안 됨)`;
}

async function main() {
  const as = (await discover("notion", NOTION_MCP_URL)) as unknown as Record<string, unknown>;
  const endpoint = String(as.authorization_endpoint);
  const cid = process.env.NOTION_MCP_CLIENT_ID?.trim();
  console.log(`돌아올 주소: ${NOTION_REDIRECT}`);
  if (!cid) console.log("NOTION_MCP_CLIENT_ID가 없어요. 노션 칸은 '준비 중'으로 보여요 (scripts/notion-register.ts로 등록)");
  else console.log(`등록 확인: ${await tryAuthorize(endpoint, cid, NOTION_REDIRECT)}`);
  if (process.argv.includes("--cimd")) {
    const meta = `${process.env.APP_URL?.replace(/\/$/, "")}${NOTION_CLIENT_METADATA_PATH}`;
    const self = await fetch(meta).then((r) => r.status).catch(() => 0);
    console.log(`공개 클라이언트 설명 ${meta}: ${self || "못 열음"}${self === 200 ? "" : " (바깥에서 열려야 노션이 읽는다)"}`);
    console.log(`노션 쪽 표시 client_id_metadata_document_supported: ${JSON.stringify(as.client_id_metadata_document_supported ?? null)}`);
    console.log(`그 주소를 client id로: ${await tryAuthorize(endpoint, meta, NOTION_REDIRECT)}`);
  }
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
