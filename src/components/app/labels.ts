// 기록 항목의 종류와 상태를 화면 말로
import type { NodeStatus, NodeType } from "@/lib/client-api";

export const TYPE_LABEL: Record<NodeType, string> = {
  decision: "결정",
  claim: "의견",
  question: "안건",
  action: "할 일",
  assumption: "전제",
  fact: "사실",
};

export const STATUS_LABEL: Record<NodeStatus, string> = {
  proposed: "제안",
  agreed: "합의",
  superseded: "바뀜",
  withdrawn: "취소",
  open: "열림",
  adopted: "받아들임",
  rejected: "안 받음",
  resolved: "정해짐",
  done: "끝냄",
  active: "유효",
  broken: "깨짐",
};
