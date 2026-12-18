// 올린 원본 파일 두는 곳. 지금은 서버 디스크(MEETY_UPLOAD_DIR, 기본 data/uploads/v1)에 팀별 폴더로.
// S3 같은 저장소로 바꿀 때 이 파일만 바꾼다 (putFile, filePath).
import fs from "node:fs";
import path from "node:path";
import { HttpError } from "./http";

export const UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
export const UPLOAD_EXTS = [".md", ".markdown", ".txt", ".pdf", ".zip"] as const;
const MIME: Record<string, string> = { ".md": "text/markdown", ".markdown": "text/markdown", ".txt": "text/plain", ".pdf": "application/pdf", ".zip": "application/zip" };

export function uploadRoot(): string {
  return process.env.MEETY_UPLOAD_DIR || path.join(process.cwd(), "data", "uploads", "v1");
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

// 사람이 준 파일 이름에서 확장자와 보여 줄 이름만 남긴다. 경로 조각은 버린다.
export function safeName(name: string): { base: string; ext: string } {
  const just = path.basename(name.replace(/\\/g, "/")).normalize("NFC");
  const ext = path.extname(just).toLowerCase();
  const base = path
    .basename(just, path.extname(just))
    .replace(/[^\p{L}\p{N}_ -]+/gu, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  return { base: base || "자료", ext };
}

// 확장자와 내용이 맞는지: pdf는 %PDF-, zip은 PK\3\4, 글은 UTF-8이고 NUL이 없어야 한다
export function checkFile(name: string, buf: Buffer): { base: string; ext: string; mime: string } {
  const { base, ext } = safeName(name);
  if (!(UPLOAD_EXTS as readonly string[]).includes(ext)) throw new HttpError("validation", `md, txt, pdf, zip만 받아요 (${ext || "확장자 없음"})`);
  if (buf.length === 0) throw new HttpError("validation", "빈 파일이에요");
  if (buf.length > UPLOAD_MAX_BYTES) throw new HttpError("payload_too_large", "10MB까지 받아요");
  if (ext === ".pdf") {
    if (buf.subarray(0, 5).toString("latin1") !== "%PDF-") throw new HttpError("validation", "PDF 파일이 아니에요");
  } else if (ext === ".zip") {
    if (buf.length < 4 || buf.readUInt32LE(0) !== 0x04034b50) throw new HttpError("validation", "zip 파일이 아니에요");
  } else {
    if (buf.includes(0)) throw new HttpError("validation", "글 파일이 아니에요");
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(buf);
    } catch {
      throw new HttpError("validation", "UTF-8 글 파일만 받아요");
    }
  }
  return { base, ext, mime: MIME[ext] };
}

// 저장하고 storage key를 돌려준다. key = <teamId>/<docId><ext>
export function putFile(teamId: string, docId: string, ext: string, buf: Buffer): string {
  if (!SAFE_ID.test(teamId) || !SAFE_ID.test(docId)) throw new Error("id에 쓸 수 없는 글자가 있어요");
  const key = `${teamId}/${docId}${ext}`;
  const file = filePath(key);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf, { mode: 0o600 });
  return key;
}

export function filePath(key: string): string {
  const root = uploadRoot();
  const p = path.join(root, key);
  if (path.relative(root, p).startsWith("..")) throw new Error("저장 위치 밖이에요");
  return p;
}
