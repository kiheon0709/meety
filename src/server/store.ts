// 저장소 깃발. MEETY_STORE=sqlite(기본, 지금과 똑같이) | postgres(5번 표).
// 회의 중 두뇌의 경계(회의 시작 읽기, 회의 끝 쓰기, 회의 뒤 정리)가 이 값을 보고 길을 고른다. 설계: docs/plan/backend-service-migration.md
export type StoreKind = "sqlite" | "postgres";

export function storeKind(): StoreKind {
  return process.env.MEETY_STORE === "postgres" ? "postgres" : "sqlite";
}
