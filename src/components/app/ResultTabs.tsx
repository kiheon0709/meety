"use client";
import { useState } from "react";
import { Tabs, tabPanelProps } from "@/components/ds";

// 회의 뒤 정리 아래쪽 탭. 판은 서버에서 그려서 넘긴다.
export function ResultTabs({ panels }: { panels: { key: string; label: string; count?: number; node: React.ReactNode }[] }) {
  const [tab, setTab] = useState(panels[0]?.key ?? "");
  const base = "result";
  return (
    <div>
      <Tabs idBase={base} label="회의 정리" items={panels.map((p) => ({ key: p.key, label: p.label, count: p.count }))} value={tab} onChange={setTab} />
      {panels.map((p) => (
        <div key={p.key} {...tabPanelProps(base, p.key)} hidden={p.key !== tab} className="pt-5 focus-visible:outline-none">
          {p.node}
        </div>
      ))}
    </div>
  );
}
