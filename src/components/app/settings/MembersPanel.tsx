"use client";
import { useState } from "react";
import { Copy, Link2 } from "lucide-react";
import { Avatar, Badge, Button, Card, EmptyState, Input, Select, Sheet, useToast } from "@/components/ds";
import { api, ApiFail, type Invite, type Member, type TeamRole } from "@/lib/client-api";
import { dateLabel } from "../format";

const err = (e: unknown, d: string) => (e instanceof ApiFail ? e.message : d);

// 팀원 목록, 계정 없는 팀원 더하기, 역할 바꾸기, 내보내기, 초대 링크
export function MembersPanel({ teamId, members: initial, invites: initialInvites, myMemberId, owner, mail = false }: { teamId: string; members: Member[]; invites: Invite[]; myMemberId: string; owner: boolean; mail?: boolean }) {
  const [inviteEmail, setInviteEmail] = useState("");
  const toast = useToast();
  const [members, setMembers] = useState(initial);
  const [invites, setInvites] = useState(initialInvites.filter((i) => !i.revoked));
  const [guest, setGuest] = useState("");
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Member | null>(null);

  const addGuest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!guest.trim()) return;
    setBusy(true);
    try {
      const m = await api.addGuest(teamId, { name: guest.trim() });
      setMembers((xs) => [...xs, m]);
      setGuest("");
      toast(`${m.name} 님을 더했어요`, { tone: "ok" });
    } catch (e) {
      toast(err(e, "더하지 못했어요"), { tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  const setRole = async (m: Member, role: TeamRole) => {
    try {
      const u = await api.updateMember(teamId, m.id, { role });
      setMembers((xs) => xs.map((x) => (x.id === m.id ? { ...x, role: u.role } : x)));
    } catch (e) {
      toast(err(e, "바꾸지 못했어요"), { tone: "danger" });
    }
  };
  const remove = async () => {
    if (!removing) return;
    try {
      await api.removeMember(teamId, removing.id);
      setMembers((xs) => xs.filter((x) => x.id !== removing.id));
      toast(`${removing.name} 님을 팀에서 뺐어요`);
    } catch (e) {
      toast(err(e, "빼지 못했어요"), { tone: "danger" });
    } finally {
      setRemoving(null);
    }
  };
  const invite = async () => {
    setBusy(true);
    try {
      const email = inviteEmail.trim();
      if (email && !/^\S+@\S+\.\S+$/.test(email)) {
        toast("이메일 주소를 확인해 주세요", { tone: "danger" });
        return;
      }
      const r = await api.createInvite(teamId, email ? { email } : {});
      setInvites((xs) => [r.invite, ...xs]);
      setLink(new URL(r.url, location.origin).toString());
      if (email) {
        toast(`${email}로 초대 메일을 보냈어요`, { tone: "ok" });
        setInviteEmail("");
      }
    } catch (e) {
      toast(err(e, "초대 링크를 만들지 못했어요"), { tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  const revoke = async (i: Invite) => {
    try {
      await api.revokeInvite(teamId, i.id);
      setInvites((xs) => xs.filter((x) => x.id !== i.id));
      toast("초대 링크를 끊었어요");
    } catch (e) {
      toast(err(e, "끊지 못했어요"), { tone: "danger" });
    }
  };
  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      toast("링크를 복사했어요", { tone: "ok" });
    } catch {
      toast("복사하지 못했어요. 링크를 길게 눌러 복사해 주세요", { tone: "warn" });
    }
  };

  return (
    <div className="space-y-10">
      <section aria-labelledby="h-members">
        <h2 id="h-members" className="mb-3 text-title-3 text-ink">
          팀원 {members.length}
        </h2>
        <ul className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface">
          {members.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <Avatar name={m.name} size={36} />
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 text-body font-medium text-ink">
                  {m.name}
                  {m.id === myMemberId && <span className="text-caption font-normal text-ink-3">나</span>}
                </p>
                <p className="text-caption text-ink-3">{m.userId ? (m.email ?? "계정 있음") : "계정 없이 이름만"}</p>
              </div>
              {owner && m.id !== myMemberId ? (
                <div className="flex w-full items-center justify-end gap-1 pl-12 sm:w-auto sm:pl-0">
                  <Select label={`${m.name} 역할`} hideLabel value={m.role} onChange={(e) => setRole(m, e.target.value as TeamRole)} className="w-28">
                    <option value="owner">팀장</option>
                    <option value="member">팀원</option>
                  </Select>
                  <Button variant="quiet" size="sm" onClick={() => setRemoving(m)}>
                    빼기
                  </Button>
                </div>
              ) : (
                <Badge tone={m.role === "owner" ? "brand" : "neutral"}>{m.role === "owner" ? "팀장" : "팀원"}</Badge>
              )}
            </li>
          ))}
        </ul>
        {owner && (
          <form onSubmit={addGuest} className="mt-5">
            <div className="flex items-end gap-2">
              <Input label="계정 없이 이름만 더하기" placeholder="이름" value={guest} onChange={(e) => setGuest(e.target.value)} maxLength={40} className="flex-1" />
              <Button type="submit" variant="secondary" size="lg" loading={busy} disabled={!guest.trim()} className="h-12">
                더하기
              </Button>
            </div>
            <p className="mt-1.5 text-caption text-ink-3">회의 참석자로만 쓰여요. 나중에 초대 링크로 들어오면 이 자리를 이어받아요.</p>
          </form>
        )}
      </section>

      {owner && (
        <section aria-labelledby="h-invite">
          <h2 id="h-invite" className="mb-1 text-title-3 text-ink">
            초대
          </h2>
          <p className="mb-3 text-body text-ink-2">{mail ? "이메일을 적으면 초대 메일도 보내요. 비워 두면 링크만 만들어요. 링크는 7일 동안 쓸 수 있어요." : "링크를 만들어 직접 보내 주세요. 링크는 7일 동안 쓸 수 있어요."}</p>
          {mail && <Input label="초대할 사람 이메일 (선택)" type="email" inputMode="email" autoComplete="off" placeholder="name@example.com" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} className="mb-3 max-w-sm" />}
          <Button variant="secondary" onClick={invite} loading={busy}>
            <Link2 className="h-4 w-4" aria-hidden /> {inviteEmail.trim() ? "초대 메일 보내기" : "초대 링크 만들기"}
          </Button>
          {invites.length > 0 ? (
            <ul className="mt-4 divide-y divide-line rounded-card border border-line bg-surface">
              {invites.map((i) => (
                <li key={i.id} className="flex items-center gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-body text-ink">{i.email ?? "누구나"} 초대</p>
                    <p className="text-caption text-ink-3">
                      {dateLabel(i.expiresAt)}까지, {i.uses}번 씀
                    </p>
                  </div>
                  <Button variant="quiet" size="sm" onClick={() => revoke(i)}>
                    끊기
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <Card className="mt-4">
              <EmptyState face={false} title="열린 초대 링크가 없어요" />
            </Card>
          )}
        </section>
      )}

      <Sheet open={!!link} onClose={() => setLink(null)} title="초대 링크">
        <p className="text-body text-ink-2">이 링크는 지금 한 번만 보여요. 복사해서 팀원에게 보내 주세요.</p>
        <p className="mt-4 break-all rounded-control bg-surface-2 px-4 py-3 font-mono text-caption text-ink">{link}</p>
        <Button block className="mt-4" onClick={copy}>
          <Copy className="h-4 w-4" aria-hidden /> 복사
        </Button>
      </Sheet>

      <Sheet open={!!removing} onClose={() => setRemoving(null)} title="팀에서 빼기" side="bottom">
        <p className="text-body text-ink-2">{removing?.name} 님을 팀에서 뺄까요? 지난 회의 기록은 그대로 남아요.</p>
        <div className="mt-5 flex gap-2">
          <Button variant="secondary" className="flex-1" onClick={() => setRemoving(null)}>
            그대로 두기
          </Button>
          <Button variant="danger" className="flex-1" onClick={remove}>
            빼기
          </Button>
        </div>
      </Sheet>
    </div>
  );
}
