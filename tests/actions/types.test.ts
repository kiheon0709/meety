// 행동 기계의 등급 목록이 입구(src/lib/live/entry.ts)의 여덟 등급과 같은지 (target.md 6절).
// 행동 폴더는 entry.ts를 불러오지 않으려고 목록을 따로 두었다. 둘이 갈리면 여기서 깨진다.
import { describe, expect, it } from "vitest";
import { AUTHORITY_GRADES, GRADES as ENTRY_GRADES, gradeOfSource } from "../../src/lib/live/entry";
import { APPROVAL_GRADE, GRADES, isGrade, NO_AUTHORITY_GRADES, OUTSIDE_GRADE, SELF_GRADES, STATES } from "../../src/lib/actions/types";

describe("등급 목록", () => {
  it("입구의 여덟 등급과 글자 그대로 같다", () => {
    expect([...GRADES]).toEqual([...ENTRY_GRADES]);
  });
  it("승인 등급은 화면 누름 하나이고, 권한 없는 등급은 입구의 권한 등급을 뺀 나머지 전부다", () => {
    expect(APPROVAL_GRADE).toBe(gradeOfSource("press"));
    expect(AUTHORITY_GRADES).toContain(APPROVAL_GRADE);
    expect([...NO_AUTHORITY_GRADES].sort()).toEqual(GRADES.filter((g) => !AUTHORITY_GRADES.includes(g)).sort());
    expect(OUTSIDE_GRADE).toBe(gradeOfSource("web"));
    expect([...SELF_GRADES].sort()).toEqual([gradeOfSource("timer"), gradeOfSource("worker"), gradeOfSource("self")].sort());
  });
  it("등급 검사는 목록 밖을 받지 않는다", () => {
    for (const g of GRADES) expect(isGrade(g)).toBe(true);
    for (const g of ["", "Settings", "admin", null, undefined, 1, {}]) expect(isGrade(g)).toBe(false);
  });
  it("상태는 8절의 여덟 가지다", () => {
    expect([...STATES]).toEqual(["proposed", "approved", "recorded", "attempted", "receipt_read", "reported", "expired", "quarantined"]);
  });
});
