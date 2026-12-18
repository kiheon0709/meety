// 웹 서버가 뜰 때 한 번. 베타 판 지우기(MEETY_EPHEMERAL=1)의 훑기를 건다 (src/server/retention.ts)
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.MEETY_EPHEMERAL !== "1") return;
  const { startSweeper } = await import("./server/retention");
  startSweeper();
}
