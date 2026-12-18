// embed-exit.test.ts가 자식 프로세스로 돌린다 (H19). 시험 파일이 아니다.
// 진짜 배선(workerEmbedder)에 가짜 워커 글을 끼운다. 가짜는 모델 없이 같은 약속(ready, sab 답, id 답)으로 답하고, 답을 일부러 늦춘다.
// 이 프로세스에는 워커 말고 아무것도 이벤트 루프를 붙잡지 않는다. 그래서 할 일을 다 하면 스스로 끝나야 한다.
// 모드 (첫 인자)
//   passages  올리는 중에 passages를 부르고 기다린다 (올리기와 답 모두 늦음). 답이 와야 하고, 그 뒤 스스로 끝나야 한다
//   twice     passages 둘을 겹쳐 부르고, 다 끝난 뒤 하나를 더 부른다. 셋 다 답이 와야 한다
//   query     passages로 올린 뒤 동기 query 하나. 답이 와야 하고, 그 뒤 스스로 끝나야 한다
//   overlap   짧은 passages와 긴 passages를 겹쳐 부른다 (STUB_PER_TEXT=1이면 짧은 것의 답이 먼저). 먼저 끝난 것이 워커를 놓아도 남은 것은 답을 받아야 한다
//   loading   query만 부른다 (워커가 올리는 중이라 null). 아무도 안 기다리니 바로 끝나야 한다
import { workerEmbedder } from "../../src/lib/ingest/embed";

const READY_MS = Number(process.env.STUB_READY_MS ?? 300);
const ANSWER_MS = Number(process.env.STUB_ANSWER_MS ?? 300);
// 1이면 답 늦춤이 글 수에 비례한다 (겹친 요청의 답이 서로 다른 때에 오게)
const PER_TEXT = process.env.STUB_PER_TEXT === "1";

const STUB = `
const { parentPort, workerData } = require("node:worker_threads");
setTimeout(() => parentPort.postMessage({ type: "ready" }), ${READY_MS});
parentPort.on("message", (m) => {
  const data = new Float32Array(m.texts.length * workerData.dim).fill(m.texts.length);
  if (m.sab) {
    const flag = new Int32Array(m.sab, 0, 1);
    new Float32Array(m.sab, 4, workerData.dim).set(data.subarray(0, workerData.dim));
    Atomics.store(flag, 0, 1);
    Atomics.notify(flag, 0);
  } else setTimeout(() => parentPort.postMessage({ id: m.id, data }), ${ANSWER_MS} * (${PER_TEXT} ? m.texts.length : 1));
});
`;

const say = (s: string) => process.stdout.write(`${s}\n`);
process.on("exit", (code) => say(`exit ${code}`));

async function main() {
  const e = workerEmbedder(STUB);
  const mode = process.argv[2];
  if (mode === "passages") {
    const out = await e.passages(["가", "나"]);
    say(`answered ${out?.length} ${out?.[0]?.length} ${out?.[1]?.[0]}`);
  } else if (mode === "twice") {
    const [a, b] = await Promise.all([e.passages(["가"]), e.passages(["가", "나", "다"])]);
    const c = await e.passages(["라", "마"]);
    say(`answered ${a?.length} ${b?.length} ${c?.length}`);
  } else if (mode === "overlap") {
    const [a, b] = await Promise.all([e.passages(["가"]), e.passages(["가", "나", "다", "라"])]);
    say(`answered ${a?.length} ${b?.length}`);
  } else if (mode === "query") {
    await e.passages(["가"]);
    const q = e.query("물음");
    say(`answered ${q?.length} ${q?.[0]}`);
  } else if (mode === "loading") {
    say(`answered ${e.query("물음")}`);
  } else say(`unknown mode ${mode}`);
}
void main();
