import { serverApi, NotFound } from "@/lib/client-api/server";
import { ButtonLink, Card, EmptyState, MeetyFace, Wordmark } from "@/components/ds";
import { JoinPanel } from "@/components/app/JoinPanel";
import { dateLabel } from "@/components/app/format";

export const metadata = { title: "팀 초대" };

// 초대 받기. 로그인 없이 열린다. 로그인이 안 됐으면 가입이나 로그인 뒤 이 주소로 돌아온다.
export default async function JoinPage({ params }: PageProps<"/join/[token]">) {
  const { token } = await params;
  const api = await serverApi({ redirectOn401: false });
  const preview = await api.invitePreview(token).catch((e) => (e instanceof NotFound ? null : Promise.reject(e)));
  const me = preview?.valid ? await api.me().catch(() => null) : null;
  const here = `/join/${encodeURIComponent(token)}`;

  return (
    <div className="flex min-h-dvh flex-col bg-bg px-5">
      <header className="mx-auto flex h-16 w-full max-w-[440px] items-center">
        <Wordmark />
      </header>
      <main className="mx-auto w-full max-w-[440px] flex-1 pb-16 pt-6 sm:pt-12">
        {!preview || !preview.valid ? (
          <Card>
            <EmptyState heading="h1" face={false} title="쓸 수 없는 초대예요" body="기한이 지났거나 끊긴 링크예요. 초대한 사람에게 새 링크를 받아 주세요." action={<ButtonLink href="/" variant="secondary">처음으로</ButtonLink>} />
          </Card>
        ) : (
          <>
            <MeetyFace size={56} className="mb-5" />
            <p className="text-body text-ink-2">{preview.invitedBy} 님이 초대했어요</p>
            <h1 className="mt-1 text-title-1 text-ink">{preview.teamName}</h1>
            <p className="mt-2 text-caption text-ink-3">
              {preview.role === "owner" ? "팀장" : "팀원"}으로 들어가요. {dateLabel(preview.expiresAt)}까지 쓸 수 있는 링크예요.
            </p>
            {me ? (
              <JoinPanel token={token} myName={me.user.name} guests={preview.guestMembers} />
            ) : (
              <div className="mt-8 space-y-2">
                <ButtonLink href={`/signup?next=${encodeURIComponent(here)}`} size="lg" block>
                  가입하고 들어가기
                </ButtonLink>
                <ButtonLink href={`/login?next=${encodeURIComponent(here)}`} size="lg" variant="secondary" block>
                  로그인하고 들어가기
                </ButtonLink>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}
