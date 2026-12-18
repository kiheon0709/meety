"use client";
// 미티 목소리 고르기 (팀장): Soniox 한국어 화자 둘. 고르면 바로 저장하고, 다음 회의부터 그 목소리로 말한다
import { useState } from "react";
import { Segmented, useToast } from "@/components/ds";
import { api, failText, type TtsVoice } from "@/lib/client-api";

const VOICES: { key: TtsVoice; label: string }[] = [
  { key: "Jiwoo", label: "지우 (여성)" },
  { key: "Hyunwoo", label: "현우 (남성)" },
];

export function VoicePicker({ teamId, owner, saved }: { teamId: string; owner: boolean; saved: TtsVoice | null }) {
  const toast = useToast();
  const [v, setV] = useState<TtsVoice>(saved ?? "Jiwoo");
  const pick = async (next: TtsVoice) => {
    const prev = v;
    setV(next);
    try {
      await api.updateTeam(teamId, { voice: next });
      toast("저장했어요. 다음 회의부터 이 목소리로 말해요", { tone: "ok" });
    } catch (e) {
      setV(prev);
      toast(failText(e, "저장하지 못했어요"), { tone: "danger" });
    }
  };
  return (
    <section aria-labelledby="h-voice">
      <h2 id="h-voice" className="mb-3 text-title-3 text-ink">
        미티 목소리
      </h2>
      {owner ? <Segmented label="미티 목소리" className="w-full" value={v} onChange={pick} items={VOICES} /> : <p className="text-body text-ink">{VOICES.find((x) => x.key === v)?.label}</p>}
    </section>
  );
}
