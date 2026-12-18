"use client";
// 회의 뒤 임시 화자 고치기: 목소리를 등록 안 한 사람의 말은 "화자 N"으로 적힌다. 누구 말인지 팀원을 고르면
// 그 말의 화자, 회의 참석자, 이 회의에서 그 화자에게 간 할 일과 결정의 담당이 한 번에 바뀐다 (5번 POST speakers).
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { josa } from "./format";
import { speakerHintsRaw } from "./speaker-hints";
import { Button, Card, SectionHead, Select, useToast } from "@/components/ds";
import { api, failText, type SpeakerItem } from "@/lib/client-api";

type Who = { id: string; name: string };

export function SpeakerFix({ teamId, meetingId, initial, members, canFix, voiceHref }: { teamId: string; meetingId: string; initial: SpeakerItem[]; members: Who[]; canFix: boolean; voiceHref: string }) {
  const temps = initial.filter((s) => s.temp);
  const [items, setItems] = useState(temps);
  const [justFixed, setJustFixed] = useState<string | null>(null);
  // 회의 중에 이 기기에서 고른 이름 (있으면 고르기 칸에 미리)
  const hints = JSON.parse(useSyncExternalStore(noSub, () => speakerHintsRaw(meetingId), () => "{}")) as Record<string, string>;
  if (!items.length) return null;
  const open = items.filter((s) => !s.name).length;
  return (
    <section aria-labelledby="h-speakers">
      <SectionHead id="h-speakers" title={open ? `누가 한 말인지 골라 주세요 ${open}` : "누가 한 말인지"} />
      <p className="mb-3 text-caption text-ink-3">목소리를 등록하지 않은 사람의 말은 &ldquo;화자 1&rdquo;처럼 적혀요. 팀원을 고르면 이 회의의 녹취, 참석자, 할 일 담당이 그 이름으로 바뀌어요.</p>
      <ul className="space-y-3">
        {items.map((s) => (
          <Row
            key={s.label}
            s={s}
            hint={members.find((m) => m.name === hints[s.label])?.id}
            members={members}
            canFix={canFix}
            onDone={(next, name) => {
              setItems(next.filter((x) => x.temp));
              setJustFixed(name);
            }}
            teamId={teamId}
            meetingId={meetingId}
          />
        ))}
      </ul>
      {justFixed && (
        <p className="mt-3 text-caption text-ink-2">
          다음부터 {justFixed} 님 말을 바로 알아듣게{" "}
          <Link href={voiceHref} className="text-brand underline underline-offset-2">
            목소리를 등록해 주세요
          </Link>
          .
        </p>
      )}
    </section>
  );
}

const noSub = () => () => {};

function Row({ s, hint, members, canFix, onDone, teamId, meetingId }: { s: SpeakerItem; hint?: string; members: Who[]; canFix: boolean; onDone: (items: SpeakerItem[], name: string | null) => void; teamId: string; meetingId: string }) {
  const toast = useToast();
  const router = useRouter();
  const [picked, setPick] = useState<string | null>(null);
  const pick = picked ?? s.memberId ?? hint ?? ""; // 고른 것, 지금 고친 멤버, 회의 중에 고른 이름 순
  const [editing, setEditing] = useState(!s.name);
  const [busy, setBusy] = useState(false);
  const save = async (memberId: string | null) => {
    setBusy(true);
    try {
      const r = await api.assignSpeaker(teamId, meetingId, { label: s.label, memberId });
      const name = memberId ? (members.find((m) => m.id === memberId)?.name ?? null) : null;
      toast(name ? `${josa(s.label, "을/를")} ${name} 님으로 고쳤어요` : `${josa(s.label, "으로/로")} 되돌렸어요`, { tone: "ok" });
      setEditing(!name);
      onDone(r.items, name);
      router.refresh(); // 참석자, 담당, 녹취가 바뀐다
    } catch (e) {
      toast(failText(e, "고치지 못했어요"), { tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <li>
      <Card className="p-4 sm:p-5">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <p className="text-body font-medium text-ink">{s.name ? `${s.label} → ${s.name}` : s.label}</p>
          <p className="text-caption text-ink-3">말 {s.count}번</p>
        </div>
        <ul className="mt-2 space-y-1">
          {s.samples.map((x, i) => (
            <li key={i} className="text-caption text-ink-2">
              &ldquo;{x}&rdquo;
            </li>
          ))}
        </ul>
        {!canFix ? (
          <p className="mt-3 text-caption text-ink-3">팀장이나 이 회의 참석자가 고칠 수 있어요.</p>
        ) : editing ? (
          <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
            <Select label={`${josa(s.label, "은/는")} 누구인가요`} help={hint && !s.name && picked === null ? "회의 중에 고른 이름이에요" : undefined} value={pick} onChange={(e) => setPick(e.target.value)} className="sm:flex-1">
              <option value="">팀원 고르기</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </Select>
            <Button onClick={() => void save(pick)} disabled={!pick} loading={busy}>
              고치기
            </Button>
          </div>
        ) : (
          <div className="mt-3 flex gap-2">
            <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
              다른 사람으로
            </Button>
            <Button size="sm" variant="quiet" onClick={() => void save(null)} loading={busy}>
              되돌리기
            </Button>
          </div>
        )}
      </Card>
    </li>
  );
}
