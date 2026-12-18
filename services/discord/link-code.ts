// 연결 코드 만들기 (미티 웹에 버튼이 생기기 전까지): npx tsx services/discord/link-code.ts <팀 번호>
// 나온 코드를 Discord에서 /미티 연결 <코드>로 넣는다. 30분 동안 쓸 수 있다
import "../../scripts/env";
import { makeLinkCode } from "./link";

const team = process.argv[2];
if (!team) {
  console.error("쓰는 법: npx tsx services/discord/link-code.ts <팀 번호>");
  process.exit(1);
}
console.log(makeLinkCode(team, process.env.RT_TICKET_SECRET ?? ""));
