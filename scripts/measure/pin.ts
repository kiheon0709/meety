// 측정 판을 한 커밋에 고정한다 (11/10: 판 도중 통합 폴더가 바뀌어 A와 멘토링 구간이 다른 코드로 돈 일).
// 대상 폴더의 커밋을 <base>/pin-<커밋>에 git worktree(분리 HEAD)로 떠서, 서버와 측정 스크립트를 그 폴더에서 돌린다.
// git에 없는 것 가운데 판에 필요한 것: node_modules와 voice/cache는 APFS 복제(cp -c, 자리 거의 안 씀)로, .env.local은 링크로.
// 같은 커밋 폴더가 이미 있으면 다시 쓴다. 지우지 않는다 (필요 없어지면 사람이 git worktree remove).
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const git = (cwd: string, args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

export function headOf(dir: string): string {
  return git(dir, ["rev-parse", "--short", "HEAD"]);
}

export function pinTree(src: string, commit: string, base: string, opts: { copy?: string[]; link?: string[] } = {}): string {
  const sha = git(src, ["rev-parse", "--short", commit]);
  const dir = path.join(base, `pin-${sha}`);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(base, { recursive: true });
    git(src, ["worktree", "add", "--detach", dir, sha]);
  } else if (headOf(dir) !== sha) throw new Error(`${dir}가 ${sha}가 아니에요 (${headOf(dir)})`);
  for (const rel of opts.copy ?? ["node_modules", "voice/cache"]) {
    const from = path.join(src, rel);
    const to = path.join(dir, rel);
    if (!fs.existsSync(from) || fs.existsSync(to)) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    try {
      execFileSync("cp", ["-c", "-R", from, to]); // APFS 복제
    } catch {
      execFileSync("cp", ["-R", from, to]);
    }
  }
  for (const rel of opts.link ?? [".env.local"]) {
    const from = path.join(src, rel);
    const to = path.join(dir, rel);
    if (fs.existsSync(from) && !fs.existsSync(to)) fs.symlinkSync(from, to);
  }
  return dir;
}

if (process.argv[1]?.endsWith("pin.ts")) {
  const [src, commit = "HEAD", base] = process.argv.slice(2);
  if (!base) throw new Error("고정 폴더를 둘 곳을 주세요 (run.ts는 본 저장소의 .claude/pins)");
  console.log(pinTree(path.resolve(src), commit, path.resolve(base)));
}
