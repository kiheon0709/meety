import { serverApi } from "@/lib/client-api/server";
import { SettingsHeader } from "@/components/app/settings/SettingsHeader";
import { AccountPanel } from "@/components/app/settings/AccountPanel";

export const metadata = { title: "내 계정" };

export default async function AccountSettings({ params }: PageProps<"/t/[team]/settings/account">) {
  const { team: teamId } = await params;
  const me = await (await serverApi()).me();
  return (
    <div className="mx-auto w-full max-w-[720px] px-5 pb-16 lg:px-10">
      <SettingsHeader teamId={teamId} title="내 계정" />
      <AccountPanel name={me.user.name} email={me.user.email} />
    </div>
  );
}
