import { NextResponse } from "next/server";
import { notionClientMetadata } from "@/lib/integrations/notion";

export const dynamic = "force-dynamic";

// 노션 MCP용 클라이언트 설명서 (Client ID Metadata Document). 공개 https 서버(베타)에서
// NOTION_MCP_CLIENT_ID=<APP_URL>/api/integrations/notion/client-metadata 로 두면 동적 등록 없이 이 주소가 client id가 되고,
// 노션이 이 글을 읽어 이름("미티")과 돌아올 주소를 안다. 비밀 값은 없다(누구나 읽어도 되는 글)
export function GET() {
  return NextResponse.json(notionClientMetadata(), { headers: { "cache-control": "public, max-age=3600" } });
}
