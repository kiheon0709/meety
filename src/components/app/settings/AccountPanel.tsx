"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Card, Input, useToast } from "@/components/ds";
import { api, ApiFail, auth } from "@/lib/client-api";
import { DeleteAccount, MyData } from "./Privacy";

export function AccountPanel({ name: initial, email }: { name: string; email: string }) {
  const router = useRouter();
  const toast = useToast();
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState<null | "save" | "out">(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy("save");
    try {
      await api.updateMe({ name: name.trim() });
      toast("저장했어요", { tone: "ok" });
      router.refresh();
    } catch (err) {
      toast(err instanceof ApiFail ? err.message : "저장하지 못했어요", { tone: "danger" });
    } finally {
      setBusy(null);
    }
  };
  const signOut = async () => {
    setBusy("out");
    try {
      await auth.signOut();
    } finally {
      router.push("/");
    }
  };
  return (
    <div className="space-y-8">
      <Card className="p-4 sm:p-5">
        <form onSubmit={save} className="space-y-4">
          <Input label="이름" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} />
          <Input label="이메일" value={email} readOnly disabled />
          <div className="flex justify-end">
            <Button type="submit" loading={busy === "save"} disabled={name.trim() === initial || !name.trim()}>
              저장
            </Button>
          </div>
        </form>
      </Card>
      <Button variant="secondary" block onClick={signOut} loading={busy === "out"}>
        로그아웃
      </Button>
      <section aria-labelledby="h-privacy" className="space-y-3 pt-4">
        <h2 id="h-privacy" className="text-label font-semibold text-ink-2">내 정보</h2>
        <MyData />
        <DeleteAccount email={email} />
      </section>
    </div>
  );
}
