import { ButtonLink, EmptyState } from "@/components/ds";

export default function NotFound() {
  return (
    <div className="mx-auto max-w-md px-5 py-20">
      <EmptyState heading="h1" title="여기엔 아무것도 없어요" body="주소가 바뀌었거나 지워진 항목이에요." action={<ButtonLink href="/">처음으로</ButtonLink>} />
    </div>
  );
}
