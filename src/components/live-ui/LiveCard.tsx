// 미티가 말할 때 같이 보이는 작은 카드 (두뇌가 고른 캔버스 또는 근거). 허용된 꼴만 그린다: 근거, 전과 지금, 언제 정했나, 글.
// 폰 한 화면이 붐비지 않게 말과 같이 뜰 때는 줄을 셋까지만. 따로 뜨는 카드(자료 찾기, 제안)는 rows로 더 보인다.
import { cn } from "@/components/ds";
import type { CanvasSpec } from "@/lib/live/contract";
import type { ScreenCanvas } from "@/components/meety/canvas";
import { plain } from "./view-model";

const MAX_ROWS = 3;
const MINORITY = "다른 의견"; // 두뇌 갈등 구조(11차)가 비교 카드에 붙이는 소수 의견 줄 이름

// 두뇌가 글 카드 끝에 붙이는 출처 줄: "출처: 10/28 회의", "근거: …", "출처(웹): 제목 — https://…"
const SOURCE = /^(출처(?:\(웹\))?|근거):\s*(.+?)(?:\s+—\s+(https?:\/\/\S+))?$/;

function Line({ text }: { text: string }) {
  const m = SOURCE.exec(text);
  if (!m) return <p className="mt-1 font-medium text-ink">{plain(text)}</p>;
  return (
    <p className="mt-1 text-micro text-ink-3">
      {m[1].startsWith("근거") ? "근거" : "출처"}{" "}
      {m[3] ? (
        <a href={m[3]} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-ink-2">
          {plain(m[2])}
        </a>
      ) : (
        plain(m[2])
      )}
    </p>
  );
}

// bare: 테두리 없이 (이미 카드 안에 있을 때)
export function LiveCard({ spec: raw, className, rows = MAX_ROWS, bare }: { spec: CanvasSpec; className?: string; rows?: number; bare?: boolean }) {
  const MAX_ROWS = rows;
  const box = bare ? cn("text-body", className) : cn("rounded-control border border-line bg-surface-2/60 px-4 py-3 text-caption", className);
  const spec = raw as ScreenCanvas;
  if (spec.kind === "table") {
    // 채점판, 기준표: 안마다 기준별 값. 고른 안(pick)은 굵게. 말과 같이 뜰 때도 안은 다 보인다 (최대 6).
    // 두뇌는 말에 안 나온 칸을 "?"로 보낸다 (판정하지 않음): "안 나옴"으로 흐리게
    const cols = spec.columns.slice(0, 4);
    return (
      <div className={box}>
        <p className="mb-2 font-medium text-ink-2">{plain(spec.title)}</p>
        <table className="w-full table-fixed border-collapse text-left">
          <thead>
            <tr className="text-micro text-ink-3">
              <th scope="col" className="w-[34%] pb-1 pr-2 font-normal">
                <span className="sr-only">안</span>
              </th>
              {cols.map((c, i) => (
                <th key={i} scope="col" className="pb-1 pr-1 font-normal">
                  {plain(c)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {spec.rows.slice(0, Math.max(MAX_ROWS, 6)).map((r, i) => {
              const on = !!spec.pick && r.label === spec.pick;
              return (
                <tr key={i} className={cn("border-t border-line", on ? "font-semibold text-ink" : "text-ink-2")}>
                  <th scope="row" className={cn("py-1.5 pr-2 text-left", on ? "font-semibold" : "font-medium text-ink")}>
                    {plain(r.label)}
                    {on && <span className="ml-1 text-micro font-medium text-brand">고른 안</span>}
                  </th>
                  {cols.map((_, k) => (
                    <td key={k} className="py-1.5 pr-1 tabular-nums">
                      {r.cells[k] === undefined ? "" : String(r.cells[k]).trim() === "?" ? <span className="text-ink-3">안 나옴</span> : plain(String(r.cells[k]))}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }
  if (spec.kind === "evidence") {
    return (
      <div className={box}>
        <p className="mb-1.5 font-medium text-ink-2">근거</p>
        <ul className="space-y-1.5">
          {spec.items.slice(0, MAX_ROWS).map((e, i) => (
            <li key={i} className="text-ink-2">
              <span className="text-ink">{plain(e.label)}</span>
              {e.quote && <span className="ml-1.5 text-ink-3">&ldquo;{plain(e.quote)}&rdquo;</span>}
            </li>
          ))}
        </ul>
      </div>
    );
  }
  if (spec.kind === "compare" && spec.bLabel !== "지금") {
    // 두 입장 나란히 (의견 정리): 어느 쪽도 지우지 않는다.
    // "다른 의견" 줄은 두 안에 묻힌 소수 의견(두뇌가 이름을 빼고 보냄): 어느 쪽 칸에도 넣지 않고 아래에 따로
    const other = spec.rows.filter((r) => r.label === MINORITY && String(r.a).trim());
    const rows = spec.rows.filter((r) => r.label !== MINORITY);
    return (
      <div className={box}>
        <p className="mb-2 font-medium text-ink-2">{plain(spec.title)}</p>
        <div className="grid grid-cols-2 gap-2">
          {[
            [spec.aLabel, rows.map((r) => r.a)],
            [spec.bLabel, rows.map((r) => r.b)],
          ].map(([label, xs], i) => (
            <div key={i} className="rounded-control bg-surface px-3 py-2">
              <p className="text-micro text-ink-3">{plain(String(label))}</p>
              {(xs as (string | number)[]).slice(0, MAX_ROWS).map((x, k) => (
                <p key={k} className="mt-0.5 font-medium text-ink">
                  {plain(String(x))}
                </p>
              ))}
            </div>
          ))}
        </div>
        {other.map((r, i) => (
          <div key={i} className="mt-2 rounded-control border border-dashed border-line-strong px-3 py-2">
            <p className="text-micro text-ink-3">다른 의견 (누가 했는지는 빼고)</p>
            <p className="mt-0.5 font-medium text-ink">{plain(String(r.a))}</p>
          </div>
        ))}
      </div>
    );
  }
  if (spec.kind === "compare") {
    return (
      <div className={box}>
        <p className="mb-1.5 font-medium text-ink-2">{plain(spec.title)}</p>
        <dl className="space-y-1.5">
          {spec.rows.slice(0, MAX_ROWS).map((r, i) => (
            <div key={i} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5">
              <dt className="text-ink-3">{plain(spec.aLabel)}</dt>
              <dd className="text-ink-3 line-through decoration-ink-3/60">{String(r.a)}</dd>
              <dt className="text-ink-3">{plain(spec.bLabel)}</dt>
              <dd className="font-medium text-ink">{String(r.b)}</dd>
            </div>
          ))}
        </dl>
      </div>
    );
  }
  if (spec.kind === "timeline") {
    return (
      <div className={box}>
        <p className="mb-1.5 font-medium text-ink-2">{plain(spec.title)}</p>
        <ol className="space-y-1">
          {spec.points.slice(-MAX_ROWS).map((p, i) => (
            <li key={i} className={cn("flex gap-3", p.current ? "font-medium text-ink" : "text-ink-2")}>
              <span className="w-10 shrink-0 tabular-nums text-ink-3">{p.date}</span>
              {plain(p.label)}
            </li>
          ))}
        </ol>
      </div>
    );
  }
  if (spec.kind === "text") {
    return (
      <div className={box}>
        <p className="text-ink-3">{plain(spec.title)}</p>
        {spec.lines.slice(0, MAX_ROWS).map((l, i) => (
          <Line key={i} text={l} />
        ))}
      </div>
    );
  }
  return null;
}
