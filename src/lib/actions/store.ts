// 바깥 행동의 저장소 접점 (docs/pipeline/target.md 6절 "조절과 행동", 8절 "바깥 행동").
// 기계 돌리개(machine.ts의 ActionRunner)는 이 접점으로만 저장한다. 승인된 기록은 먼저 저장하고 다시 읽어 확인한 뒤에야 시도한다.
// 사건은 기다리지 않고 뒤에서 적는다 (6절: 바깥 행동의 기록 사건만 먼저 저장).
// 이 물결에는 메모리 저장소 하나만 있다. 데이터베이스 표는 아직 없다 (권하는 표는 주기 기록에 적었다).
import type { ActionEvent, ApprovedRecord } from "./types";

export interface ActionStore {
  // 승인된 기록을 저장한다. 같은 id가 이미 있으면 같은 기록일 때만 받아들이고, 다르면 거절(던짐)한다.
  // 약속이 풀렸다는 것은 저장소가 저장을 마쳤다는 뜻이어야 한다 (쓰기를 미뤄 두는 저장소는 이 약속을 못 지킨다)
  saveApproved(rec: ApprovedRecord): Promise<void>;
  // 저장된 기록을 다시 읽는다. 없으면 null
  readApproved(id: string): Promise<ApprovedRecord | null>;
  // 이 행동의 시도 자리를 잡는다. 처음 한 번만 true다. 같은 저장소를 쓰는 다른 실행이 먼저 잡았으면 false
  claimAttempt(id: string, at: number): Promise<boolean>;
  // 사건 하나를 덧붙인다. 기계는 이 약속을 기다리지 않는다
  appendEvent(ev: ActionEvent): Promise<void>;
}

// 깊은 복사. 저장소 밖에서 고쳐도 저장된 것이 안 바뀌게 한다
const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

const sameSaved = (a: ApprovedRecord, b: ApprovedRecord) => JSON.stringify(a) === JSON.stringify(b);

// 메모리 저장소. 저장소 객체마다 따로다 (모듈 상태가 없다). 시험과 나중의 그림자 잇기에 쓴다
export class MemoryActionStore implements ActionStore {
  private readonly records = new Map<string, ApprovedRecord>();
  private readonly claims = new Map<string, number>();
  private readonly log: ActionEvent[] = [];

  async saveApproved(rec: ApprovedRecord): Promise<void> {
    const prev = this.records.get(rec.id);
    if (prev && !sameSaved(prev, rec)) throw new Error("다른 기록이 이미 저장되어 있다");
    this.records.set(rec.id, copy(rec));
  }

  async readApproved(id: string): Promise<ApprovedRecord | null> {
    const r = this.records.get(id);
    return r ? copy(r) : null;
  }

  async claimAttempt(id: string, at: number): Promise<boolean> {
    if (this.claims.has(id)) return false;
    this.claims.set(id, at);
    return true;
  }

  async appendEvent(ev: ActionEvent): Promise<void> {
    this.log.push(copy(ev));
  }

  // ── 시험과 점검용 읽기 (기다리지 않고 지금 저장된 것을 본다) ──
  hasRecord(id: string): boolean {
    return this.records.has(id);
  }
  peekRecord(id: string): ApprovedRecord | null {
    const r = this.records.get(id);
    return r ? copy(r) : null;
  }
  claimedAt(id: string): number | undefined {
    return this.claims.get(id);
  }
  get events(): readonly ActionEvent[] {
    return this.log;
  }
}
