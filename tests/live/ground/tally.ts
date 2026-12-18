// 근거 검사 그림자 시험의 도우미: 회의별 표를 역할마다 합친다 (지휘 보고 표용).
import type { RoleKind } from "../../../src/lib/live/contract";
import type { GroundRoleTally, GroundShadowTable } from "../../../src/lib/live/ground-shadow";

export interface GroundMerged {
  meetings: number;
  checked: number;
  errors: number;
  skipped: number;
  roles: Partial<Record<RoleKind, GroundRoleTally>>;
}
export function emptyGround(): GroundMerged {
  return { meetings: 0, checked: 0, errors: 0, skipped: 0, roles: {} };
}
const add = <K extends string>(into: Partial<Record<K, number>>, from: Partial<Record<K, number>>) => {
  for (const [k, v] of Object.entries(from) as [K, number][]) into[k] = (into[k] ?? 0) + v;
};
export function mergeGround(into: GroundMerged, t: GroundShadowTable | undefined): GroundMerged {
  into.meetings++;
  if (!t) return into;
  into.checked += t.checked;
  into.errors += t.errors;
  into.skipped += t.skipped;
  for (const [role, r] of Object.entries(t.roles) as [RoleKind, GroundRoleTally][]) {
    const o = (into.roles[role] ??= { checked: 0, pass: 0, fail: 0, notCheckable: 0, outsideOnly: 0, reasons: {}, missing: {}, sites: {} });
    o.checked += r.checked;
    o.pass += r.pass;
    o.fail += r.fail;
    o.notCheckable += r.notCheckable;
    o.outsideOnly += r.outsideOnly;
    add(o.reasons, r.reasons);
    add(o.missing, r.missing);
    add(o.sites, r.sites);
  }
  return into;
}
