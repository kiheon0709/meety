"use client";
// 노션 연결 (팀마다 하나): 연결하기(노션 인가 화면으로), 페이지 가져오기, 가져온 페이지, 끊기(팀장).
// 가져오기: 주소를 넣으면 그 페이지와 아래 페이지 목록(깊이·개수 한도)과 값 어림을 보여 주고 고른 것만 가져온다. 주소가 아니면 노션에서 이름으로 찾는다.
import { useEffect, useState } from "react";
import { Badge, Button, Card, Input, useToast } from "@/components/ds";
import { api, failText, type Doc, type NotionHit, type NotionStatus, type NotionTree } from "@/lib/client-api";
import { parse } from "@/lib/client-api/http";

export function NotionPanel({ teamId, owner, initial, justConnected }: { teamId: string; owner: boolean; initial: NotionStatus; justConnected: boolean }) {
  const toast = useToast();
  const [st, setSt] = useState(initial);
  const [page, setPage] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<null | "connect" | "find" | "import" | "cut">(null);
  const [hits, setHits] = useState<NotionHit[] | null>(null);
  const [tree, setTree] = useState<NotionTree | null>(null);
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [confirmCut, setConfirmCut] = useState(false);

  // 노션 인가에서 돌아옴 (?notion=ok). 한 번만 알린다
  useEffect(() => {
    if (!justConnected) return;
    toast("연결됐어요. 이제 회의 중에 노션에서 찾아볼 수 있어요", { tone: "ok" });
    history.replaceState(null, "", location.pathname);
  }, [justConnected, toast]);

  // 서버가 노션 인가 화면으로 302를 준다. 노션 앱 키가 없으면(503) 그 자리에서 알린다
  const connect = async () => {
    setBusy("connect");
    const url = api.notionConnectUrl(teamId);
    try {
      const r = await fetch(url, { redirect: "manual", credentials: "same-origin" });
      if (r.type === "opaqueredirect" || r.ok) return location.assign(url);
      await parse(r, "팀", () => {});
    } catch (e) {
      // 503 unavailable(서버에 노션 앱 키가 없음)도 서버 문구를 그대로 쓴다
      toast(failText(e, "노션에 연결하지 못했어요"), { tone: "danger" });
    }
    setBusy(null);
  };

  // 노션이 토큰을 거뒀거나 만료됨(서버가 409 "다시 연결해 주세요") → 다시 연결 화면으로
  const failed = (e: unknown, fallback: string) => {
    const t = failText(e, fallback);
    if (/다시 연결|연결돼 있지/.test(t)) {
      setSt((s) => ({ ...s, status: "expired" }));
      setTree(null);
      setHits(null);
    }
    setErr(t);
  };

  const isRef = (v: string) => /^https?:\/\//i.test(v) || /^[0-9a-f-]{32,36}$/i.test(v);

  // 주소면 아래 페이지 목록, 아니면 이름으로 찾기
  const find = async (e: React.FormEvent) => {
    e.preventDefault();
    const v = page.trim();
    if (!v) return setErr("노션 페이지 주소나 이름을 넣어 주세요");
    setBusy("find");
    setErr(null);
    setTree(null);
    setHits(null);
    try {
      if (isRef(v)) await openTree(v);
      else {
        const r = await api.notionSearch(teamId, v);
        setHits(r);
        if (!r.length) setErr("노션에서 찾지 못했어요. 다른 말로 찾거나 주소를 넣어 주세요");
      }
    } catch (e) {
      failed(e, "노션에서 찾지 못했어요");
    } finally {
      setBusy(null);
    }
  };

  const openTree = async (ref: string) => {
    const t = await api.notionTree(teamId, ref);
    setTree(t);
    setHits(null);
    setPick(new Set(t.pages.filter((p) => !p.imported).map((p) => p.id)));
  };

  const fromHit = async (h: NotionHit) => {
    setBusy("find");
    setErr(null);
    try {
      await openTree(h.url);
    } catch (e) {
      failed(e, "페이지를 읽지 못했어요");
    } finally {
      setBusy(null);
    }
  };

  const add = async () => {
    if (!tree || !pick.size) return;
    setBusy("import");
    setErr(null);
    try {
      const r = await api.notionImportMany(teamId, [...pick]);
      const ok = r.flatMap((x) => (x.doc ? [x.doc] : []));
      setSt((s) => ({ ...s, pages: [...ok, ...s.pages.filter((x: Doc) => !ok.some((d) => d.id === x.id))] }));
      const failed = r.filter((x) => x.error).length;
      setTree(null);
      setPage("");
      toast(failed ? `${ok.length}개를 가져왔어요. ${failed}개는 못 가져왔어요` : `${ok.length}개를 가져왔어요. 미티가 읽는 동안 잠시 기다려 주세요`, { tone: failed ? "warn" : "ok" });
    } catch (e) {
      failed(e, "가져오지 못했어요");
    } finally {
      setBusy(null);
    }
  };

  const toggle = (id: string) =>
    setPick((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const picked = tree?.pages.filter((p) => pick.has(p.id)) ?? [];
  const pickedChars = picked.reduce((n, p) => n + p.chars, 0);
  const pickedUsd = tree && tree.estimate.chars ? (tree.estimate.usd * pickedChars) / tree.estimate.chars : 0;
  const cost = (usd: number) => (usd < 0.01 ? "1센트 안쪽" : `약 $${usd.toFixed(2)}`);

  const cut = async () => {
    setBusy("cut");
    try {
      await api.notionDisconnect(teamId);
      setSt((s) => ({ ...s, connected: false, status: null, pages: [] }));
      setConfirmCut(false);
      toast("노션 연결을 끊었어요");
    } catch (e) {
      toast(failText(e, "끊지 못했어요"), { tone: "danger" });
    } finally {
      setBusy(null);
    }
  };

  const expired = st.status === "expired";
  // 서버에 노션 앱 키가 없으면 새로 연결하지 못한다: "준비 중"으로 보이고 단추가 안 눌린다 (이미 연결한 팀은 그대로)
  const soon = !st.ready && (!st.connected || expired);
  return (
    <section aria-labelledby="h-notion">
      <div className="mb-3 flex items-center justify-between">
        <h2 id="h-notion" className="text-title-3 text-ink">
          노션
        </h2>
        <Badge tone={st.connected && !expired ? "ok" : expired && !soon ? "warn" : "neutral"}>{soon ? "준비 중" : expired ? "다시 연결 필요" : st.connected ? "연결됨" : "연결 안 함"}</Badge>
      </div>
      <Card className="p-4 sm:p-5">
        {soon ? (
          <>
            <p className="text-body text-ink-2">노션 연결은 준비 중이에요. 그때까지는 노션에서 내보낸 zip 파일을 아래 자료 올리기로 올려 주세요.</p>
            <Button className="mt-4" disabled>
              노션 연결하기
            </Button>
          </>
        ) : !st.connected || expired ? (
          <>
            <p className="text-body text-ink-2">{expired ? "노션 연결이 끝났어요. 다시 연결해 주세요. 가져온 페이지는 그대로 이어서 읽어요." : "팀 노션을 연결하면 미티가 회의 중에 노션에서 찾아 답해요. 자주 보는 페이지는 미리 읽어 둘 수도 있어요."}</p>
            <p className="mt-2 text-caption text-ink-3">연결한 사람이 노션에서 허락한 페이지는 팀원 모두가 회의에서 찾아볼 수 있게 돼요.</p>
            <p className="mt-1 text-caption text-ink-3">노션이 미티에게 주는 권한에는 고치기도 들어 있어요. 미티는 읽기만 해요.</p>
            {owner ? (
              <Button className="mt-4" onClick={() => void connect()} loading={busy === "connect"}>
                {expired ? "다시 연결하기" : "노션 연결하기"}
              </Button>
            ) : (
              <p className="mt-4 text-body text-ink-2">{expired ? "팀장이 다시 연결할 수 있어요." : "노션 연결은 팀장이 할 수 있어요."}</p>
            )}
          </>
        ) : (
          <div className="space-y-4">
            <p className="text-body text-ink-2">회의 중에 &ldquo;미티야, 노션에서 ○○ 찾아 줘&rdquo;라고 하면 미티가 노션에서 찾아 답해요. 자주 보는 페이지를 미리 읽어 두면 더 빨리 답해요.</p>
            <form onSubmit={find} className="space-y-3" noValidate>
              <Input
                label="미리 읽어 둘 노션 페이지"
                placeholder="주소(https://www.notion.so/...) 또는 페이지 이름"
                value={page}
                onChange={(e) => setPage(e.target.value)}
                error={err ?? undefined}
                autoComplete="off"
                help="맨 위 페이지 주소를 넣으면 그 아래 페이지도 같이 골라요. 이름을 넣으면 노션에서 찾아요"
              />
              <div className="flex justify-end">
                <Button type="submit" variant={tree || hits ? "secondary" : "primary"} loading={busy === "find"}>
                  {isRef(page.trim()) ? "아래 페이지 보기" : "노션에서 찾기"}
                </Button>
              </div>
            </form>

            {hits && hits.length > 0 && (
              <ul aria-label="노션에서 찾은 페이지" className="divide-y divide-line rounded-lg border border-line">
                {hits.map((h) => (
                  <li key={h.id} className="flex items-center gap-3 px-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-body text-ink">{h.title}</p>
                      {h.path && <p className="truncate text-caption text-ink-3">{h.path}</p>}
                    </div>
                    <Button size="sm" variant="secondary" onClick={() => void fromHit(h)} disabled={busy !== null}>
                      고르기
                    </Button>
                  </li>
                ))}
              </ul>
            )}

            {tree && (
              <div className="rounded-lg border border-line">
                <p className="border-b border-line px-3 py-2.5 text-caption text-ink-2">
                  {tree.root.title}와 그 아래에서 {tree.pages.length}개를 찾았어요.
                  {tree.truncated ? ` 한도에 걸려 ${tree.limits.maxDepth}단계 아래까지, ${tree.limits.maxPages}개까지만 읽었어요. 더 아래는 그 페이지 주소로 다시 가져와 주세요.` : ""}
                </p>
                <ul aria-label="가져올 페이지" className="max-h-80 divide-y divide-line overflow-y-auto">
                  {tree.pages.map((p) => (
                    <li key={p.id}>
                      <label className="flex cursor-pointer items-center gap-3 py-2 pr-3" style={{ paddingLeft: `${12 + p.depth * 16}px` }}>
                        <input type="checkbox" className="h-5 w-5 shrink-0 accent-[var(--brand)]" checked={pick.has(p.id)} onChange={() => toggle(p.id)} />
                        <span className="min-w-0 flex-1 truncate text-body text-ink">{p.title}</span>
                        <span className="shrink-0 text-caption text-ink-3">{p.imported ? "가져옴" : `${Math.max(1, Math.round(p.chars / 1000))}천 자`}</span>
                      </label>
                    </li>
                  ))}
                </ul>
                <div className="flex flex-col gap-2 border-t border-line px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-caption text-ink-2">
                    미티가 읽는 값 {cost(pickedUsd)} (글 {Math.round(pickedChars / 1000)}천 자)
                  </p>
                  <div className="flex gap-2">
                    <Button variant="quiet" size="sm" onClick={() => setTree(null)} disabled={busy === "import"}>
                      그만두기
                    </Button>
                    <Button size="sm" onClick={() => void add()} loading={busy === "import"} disabled={!pick.size}>
                      {pick.size}개 가져오기
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {st.pages.length > 0 && (
          <ul className="mt-5 divide-y divide-line border-t border-line">
            {st.pages.map((d) => (
              <li key={d.id} className="flex items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body text-ink">{d.title}</p>
                  <p className="text-caption text-ink-3">{d.status === "processing" ? "미티가 읽는 중" : d.status === "error" ? (d.error ?? "읽지 못했어요") : `사실 ${d.factCount}개`}</p>
                </div>
                {d.status === "error" && <Badge tone="danger">실패</Badge>}
              </li>
            ))}
          </ul>
        )}

        {st.connected && owner && (
          <div className="mt-4 border-t border-line pt-4">
            {confirmCut ? (
              <div className="space-y-3">
                <p className="text-body text-ink-2">끊으면 가져온 노션 페이지를 미티가 더 읽지 않아요. 페이지는 보관함으로 옮겨요.</p>
                <div className="flex flex-col gap-2 sm:flex-row-reverse sm:justify-start">
                  <Button variant="danger" onClick={() => void cut()} loading={busy === "cut"}>
                    연결 끊기
                  </Button>
                  <Button variant="secondary" onClick={() => setConfirmCut(false)} disabled={busy === "cut"}>
                    그만두기
                  </Button>
                </div>
              </div>
            ) : (
              <Button variant="quiet" size="sm" onClick={() => setConfirmCut(true)}>
                연결 끊기
              </Button>
            )}
          </div>
        )}
      </Card>
    </section>
  );
}
