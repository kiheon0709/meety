import { requireMember } from "@/server/authz";
import { hit } from "@/server/ratelimit";
import { listDocs, uploadDoc } from "@/server/docs";
import { HttpError, json, query, route } from "@/server/http";
import { UPLOAD_MAX_BYTES } from "@/server/storage";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type P = { teamId: string };
export const GET = route<P>(async (req, { teamId }) => {
  await requireMember(req.headers, teamId);
  return json({ items: await listDocs(teamId, query(req).get("status")) });
});
// multipart 칸 file 하나. 새 자료면 202(뒤에서 사실 뽑기), 같은 내용이 이미 있으면 200
export const POST = route<P>(async (req, { teamId }) => {
  const a = await requireMember(req.headers, teamId);
  hit("doc_upload", teamId, req.headers); // 팀마다, IP마다 한 시간에 몇 번까지 (운영에서)
  if (Number(req.headers.get("content-length") ?? 0) > UPLOAD_MAX_BYTES + 64 * 1024) throw new HttpError("payload_too_large", "10MB까지 받아요");
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw new HttpError("validation", "파일을 받지 못했어요");
  }
  const file = form.get("file");
  if (!(file instanceof File)) throw new HttpError("validation", "file 칸이 필요해요");
  const r = await uploadDoc(a, { name: file.name, bytes: Buffer.from(await file.arrayBuffer()) });
  return json(r.doc, r.created ? 202 : 200);
});
