"use client";
// 팀 미티 기본값 (Team.settings.meety): 회의 종류, 참여도, 역할. 팀장만 바꾼다.
// 새 회의 준비는 이 값과 지난 회의 값 가운데 나중에 정한 쪽을 쓴다 (백엔드 prep-defaults).
import { useState } from "react";
import { Button, Segmented, Toggle, useToast } from "@/components/ds";
import { api, failText, type MeetingMode, type MeetyDefaults, type RoleKind } from "@/lib/client-api";
import { MODE_TEXT, ROLE_KINDS, ROLE_TEXT, participationText, rolesFor } from "@/components/app/prep";

type Value = { mode: MeetingMode; participation: number; roles: Record<RoleKind, boolean> };

const full = (mode: MeetingMode, roles: Partial<Record<RoleKind, boolean>>) => ({ ...rolesFor(mode), ...roles });

export function MeetyDefaultsForm({ teamId, owner, saved, fallback }: { teamId: string; owner: boolean; saved: MeetyDefaults | null; fallback: { mode: MeetingMode; participation: number; roles: Partial<Record<RoleKind, boolean>> } }) {
  const toast = useToast();
  const start = saved ?? fallback;
  const [v, setV] = useState<Value>({ mode: start.mode, participation: start.participation, roles: full(start.mode, start.roles) });
  const [teamSet, setTeamSet] = useState(!!saved);
  const [busy, setBusy] = useState(false);
  const set = (x: Partial<Value>) => setV((o) => ({ ...o, ...x }));

  const save = async (clear = false) => {
    setBusy(true);
    try {
      const t = await api.updateTeam(teamId, { meety: clear ? null : v });
      setTeamSet(!!t.settings.meety);
      toast(clear ? "팀 기본값을 지웠어요. 다음 회의는 지난 회의 값을 따라요" : "저장했어요. 다음 회의 준비부터 이 값이 채워져요", { tone: "ok" });
    } catch (e) {
      toast(failText(e, "저장하지 못했어요"), { tone: "danger" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-8">
      <section aria-labelledby="h-mode">
        <h2 id="h-mode" className="mb-3 text-title-3 text-ink">
          회의 종류
        </h2>
        {owner ? (
          <Segmented label="회의 종류" className="w-full" value={v.mode} onChange={(mode) => set({ mode, participation: MODE_TEXT[mode].participation, roles: rolesFor(mode) })} items={(Object.keys(MODE_TEXT) as MeetingMode[]).map((k) => ({ key: k, label: MODE_TEXT[k].label }))} />
        ) : (
          <p className="text-body text-ink">{MODE_TEXT[v.mode].label}</p>
        )}
        <p className="mt-2 text-caption text-ink-3">{MODE_TEXT[v.mode].line}</p>
      </section>

      <section aria-labelledby="h-dial">
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="h-dial" className="text-title-3 text-ink">
            <label htmlFor="team-dial">참여도</label>
          </h2>
          <span className="text-caption text-ink-2">
            <span className="tabular-nums">{v.participation}</span> {participationText(v.participation)}
          </span>
        </div>
        <input id="team-dial" type="range" min={0} max={10} step={1} value={v.participation} disabled={!owner} onChange={(e) => set({ participation: Number(e.target.value) })} className="mt-3 h-11 w-full accent-[var(--brand)] disabled:opacity-60" aria-valuetext={`${v.participation}, ${participationText(v.participation)}`} />
        <div className="flex justify-between text-micro text-ink-3">
          <span>손만 들어요</span>
          <span>자주 말해요</span>
        </div>
      </section>

      <section aria-labelledby="h-roles">
        <h2 id="h-roles" className="mb-3 text-title-3 text-ink">
          미티가 맡을 일
        </h2>
        <ul className="divide-y divide-line rounded-card border border-line bg-surface">
          {ROLE_KINDS.map((r) => (
            <li key={r} className="flex items-center gap-3 px-4 py-3">
              <span className="min-w-0 flex-1">
                <span className="block text-body text-ink">{ROLE_TEXT[r].label}</span>
                <span className="block text-caption text-ink-3">{ROLE_TEXT[r].line}</span>
              </span>
              <Toggle label={ROLE_TEXT[r].label} checked={v.roles[r]} disabled={!owner} onChange={(on) => set({ roles: { ...v.roles, [r]: on } })} />
            </li>
          ))}
        </ul>
        <p className="mt-2 text-caption text-ink-3">켠 역할만 미티가 해요. 회의 준비와 회의 중에도 바꿀 수 있어요.</p>
      </section>

      {owner ? (
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button onClick={() => void save()} loading={busy}>
            팀 기본값으로 저장
          </Button>
          {teamSet && (
            <Button variant="secondary" onClick={() => void save(true)} disabled={busy}>
              팀 기본값 지우기
            </Button>
          )}
        </div>
      ) : (
        <p className="text-caption text-ink-3">팀 기본값은 팀장이 바꿔요.</p>
      )}
    </div>
  );
}
