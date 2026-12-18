import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Avatar, Badge, Button, EmptyState, Input, ListGroup, ListRow, Segmented, Tabs, Toggle } from "@/components/ds";
import { ChangeCard } from "@/components/app/ChangeCard";
import { results } from "@/lib/client-api/mock-data";

const html = (el: React.ReactElement) => renderToStaticMarkup(el);
const noop = () => {};

describe("기본 부품 렌더", () => {
  it("버튼: 기본 type=button, 불러오는 중이면 막고 aria-busy", () => {
    expect(html(h(Button, null, "저장"))).toContain('type="button"');
    const busy = html(h(Button, { loading: true }, "저장"));
    expect(busy).toContain("disabled");
    expect(busy).toContain('aria-busy="true"');
  });

  it("입력: 라벨이 칸에 묶이고, 오류면 aria-invalid와 설명이 붙는다", () => {
    const out = html(h(Input, { label: "이메일", error: "형식이 달라요" }));
    const id = /<input id="([^"]+)"/.exec(out)?.[1];
    expect(id).toBeTruthy();
    expect(out).toContain(`for="${id}"`);
    expect(out).toContain('aria-invalid="true"');
    expect(out).toContain(`aria-describedby="${id}-msg"`);
    expect(out).toContain("형식이 달라요");
  });

  it("탭: 고른 탭만 tabIndex 0, aria-selected", () => {
    const out = html(h(Tabs, { label: "보기", value: "b", onChange: noop, items: [{ key: "a", label: "가" }, { key: "b", label: "나", count: 3 }] }));
    expect(out).toContain('role="tablist"');
    expect(out.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(out).toMatch(/aria-selected="true"[^>]*tabindex="0"|tabindex="0"[^>]*aria-selected="true"/);
    expect(out).toContain('tabindex="-1"');
  });

  it("고르기와 토글은 라디오, 스위치 역할", () => {
    expect(html(h(Segmented, { label: "종류", value: "x", onChange: noop, items: [{ key: "x", label: "X" }, { key: "y", label: "Y" }] }))).toContain('role="radiogroup"');
    const t = html(h(Toggle, { label: "알림", checked: true, onChange: noop }));
    expect(t).toContain('role="switch"');
    expect(t).toContain('aria-checked="true"');
  });

  it("꼬리표, 아바타, 빈 화면, 목록", () => {
    expect(html(h(Badge, { tone: "warn", children: "확인 필요" }))).toContain("확인 필요");
    expect(html(h(Avatar, { name: "기헌" }))).toContain(">기<");
    const empty = html(h(EmptyState, { title: "아직 회의가 없어요" }));
    expect(empty).toContain("아직 회의가 없어요");
    expect(empty).toContain("<svg"); // 미티 얼굴
    expect(html(h(EmptyState, { title: "없음", face: false }))).not.toContain("<svg");
    const list = html(h(ListGroup, { title: "팀", children: h(ListRow, { title: "기헌", sub: "팀장" }) }));
    expect(list).toContain("<ul");
    expect(list).toContain("기헌");
  });
});

describe("바뀐 결정 카드", () => {
  it("옛것과 새것, 이유, 근거 발언을 보이고 화면 읽기용 말을 붙인다", () => {
    const c = results.mt_2.decisions[0];
    const out = html(h(ChangeCard, { c }));
    expect(out).toContain("AI 회의록 요약 서비스");
    expect(out).toContain(c.node.title);
    expect(out).toContain("line-through");
    expect(out).toContain("전에는");
    expect(out).toContain(c.reason);
    expect(out).toContain("기헌");
    expect(out).toContain("확정");
  });
  it("확인 대기면 확인 필요, 새로 정한 것은 옛것 없이", () => {
    expect(html(h(ChangeCard, { c: results.mt_2.decisions[1] }))).toContain("확인 필요");
    const add = html(h(ChangeCard, { c: results.mt_2.decisions[2] }));
    expect(add).not.toContain("line-through");
    expect(add).toContain("새로 정함");
  });
});

describe("화면 글에 옛 이름이 없다", () => {
  it("목업 데이터와 카드에 갈피가 안 나온다", () => {
    expect(JSON.stringify(results)).not.toContain("갈피");
  });
});
