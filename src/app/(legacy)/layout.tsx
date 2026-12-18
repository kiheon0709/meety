import Link from "next/link";
import { LogoMark } from "@/components/Logo";
import { BRAND } from "@/lib/brand";
import { getUser } from "@/lib/auth";
import { signOutAction } from "@/lib/actions";
import { listMembersForUser } from "@/lib/service";
import { countUnread } from "@/lib/events";
import { Bell } from "@/components/Bell";

// 대회 때 만든 화면들(SQLite에 바로 붙은 /home, /s/[id] 등). 새 화면이 실제 API에 붙을 때까지 주소 그대로 둔다.
// 맨 위 띠와 바닥은 원래 루트 레이아웃에 있던 것을 그대로 옮겼다.
export default async function LegacyLayout({ children }: { children: React.ReactNode }) {
  const user = await getUser();
  const unread = user ? countUnread(listMembersForUser(user.id).map((m) => m.id)) : 0;
  return (
    <div className="legacy min-h-full flex flex-col">
      {/* 새 화면에 아직 없는 옛 화면만 여기 남는다 (나머지는 src/proxy.ts가 새 화면으로 보낸다) */}
      <div role="note" className="bg-[#fdf3e4] px-4 py-2 text-center text-[13px] text-[#4f5753]">
        옛 화면이에요. 새 화면은{" "}
        <Link href="/t" className="font-medium text-[#0f766e] underline underline-offset-2">
          여기
        </Link>
        에 있어요.
      </div>
      <header className="sticky top-0 z-40 glass hairline-b">
        <div className="mx-auto max-w-[1360px] px-4 sm:px-5 h-12 flex items-center justify-between">
          <Link href={user ? "/home" : "/"} className="flex items-center gap-2 font-semibold tracking-tight group">
            <LogoMark className="h-7 w-7 transition-transform group-hover:-rotate-6" />
            <span className="text-[16px] font-bold">{BRAND.name}</span>
            <span className="hidden sm:inline text-[11px] font-medium text-agent ml-1 px-2 py-0.5 rounded-full bg-[var(--agent-soft)]">{BRAND.tagline}</span>
          </Link>
          <nav className="flex items-center gap-1 text-[13px]">
            {user ? (
              <>
                <Link href="/home" className="px-3 py-1.5 rounded-full text-ink-2 hover:text-ink hover:bg-black/5 transition">
                  내 프로젝트
                </Link>
                <Bell unread={unread} />
                <span className="hidden sm:inline px-2 text-ink-3">{user.name}</span>
                <form action={signOutAction}>
                  <button className="px-3 py-1.5 rounded-full text-ink-2 hover:text-ink hover:bg-black/5 transition">로그아웃</button>
                </form>
              </>
            ) : (
              <>
                <Link href="/old/login" className="px-3 py-1.5 rounded-full text-ink-2 hover:text-ink hover:bg-black/5 transition">
                  로그인
                </Link>
                <Link href="/old/signup" className="btn btn-sm btn-dark ml-1">
                  시작하기
                </Link>
              </>
            )}
          </nav>
        </div>
      </header>
      <div className="flex-1">{children}</div>
      <footer className="py-10">
        <div className="mx-auto max-w-[1360px] px-4 sm:px-5 flex items-center justify-between text-[12px] text-ink-3">
          <span className="flex items-center gap-2">
            <LogoMark className="h-4 w-4 opacity-60" /> {BRAND.name}
          </span>
          <span>{BRAND.tagline}</span>
        </div>
      </footer>
    </div>
  );
}
