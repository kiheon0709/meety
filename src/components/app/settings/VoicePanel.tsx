"use client";
import { useEffect, useReducer, useRef, useState } from "react";
import { Mic, Square } from "lucide-react";
import { Avatar, Badge, Button, Sheet, useToast } from "@/components/ds";
import { api, ApiFail, API_MODE, type VoiceStatus } from "@/lib/client-api";
import { openMedia, MEDIA_TEXT, type MediaFail } from "@/components/live-ui/media";
import { dateLabel } from "../format";
import { MAX_SECONDS, MIN_SECONDS, READ_ALOUD, enrollReduce, initEnroll } from "./enroll";

type Row = { memberId: string; name: string; voice: VoiceStatus; account: boolean };

// 목소리 등록: 팀원마다 상태, 본인(계정 없는 팀원은 팀장)이 등록과 지우기.
// 실제 판은 회의 연결(실시간 작업자)로만 등록한다(계약). 그래서 여기서는 상태 보기와 지우기, 등록은 회의 중 화면의 "목소리"에서.
const IN_MEETING = API_MODE === "real";
export function VoicePanel({ teamId, rows: initial, myMemberId, owner }: { teamId: string; rows: Row[]; myMemberId: string; owner: boolean }) {
  const toast = useToast();
  const [rows, setRows] = useState(initial);
  const [who, setWho] = useState<Row | null>(null);
  const [removing, setRemoving] = useState<Row | null>(null);
  const can = (r: Row) => r.memberId === myMemberId || (owner && !r.account);

  const remove = async () => {
    if (!removing) return;
    try {
      await api.deleteVoice(teamId, removing.memberId);
      setRows((xs) => xs.map((x) => (x.memberId === removing.memberId ? { ...x, voice: { enrolled: false, enrolledAt: null, seconds: null, consentAt: null, model: null } } : x)));
      toast("목소리 등록을 지웠어요");
    } catch (e) {
      toast(e instanceof ApiFail ? e.message : "지우지 못했어요", { tone: "danger" });
    } finally {
      setRemoving(null);
    }
  };

  return (
    <>
      <p className="mb-5 text-body text-ink-2">목소리를 등록하면 미티가 회의에서 누가 말했는지 알아들어요. 등록하지 않아도 회의는 할 수 있어요.</p>
      {IN_MEETING && <p className="-mt-2 mb-5 rounded-control bg-surface-2 px-4 py-3 text-caption text-ink-2">등록은 회의를 시작한 뒤 회의 화면 아래의 &ldquo;목소리&rdquo;에서 해요. 한 문장만 읽으면 돼요.</p>}
      <ul className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface">
        {rows.map((r) => (
          <li key={r.memberId} className="flex items-center gap-3 px-4 py-3">
            <Avatar name={r.name} size={36} />
            <div className="min-w-0 flex-1">
              <p className="text-body font-medium text-ink">{r.name}</p>
              <p className="text-caption text-ink-3">{r.voice.enrolled ? `${r.voice.enrolledAt ? dateLabel(r.voice.enrolledAt) : ""} 등록, ${r.voice.seconds ?? 0}초` : "아직 등록 안 함"}</p>
            </div>
            {r.voice.enrolled ? (
              <>
                <Badge tone="ok">등록됨</Badge>
                {can(r) && (
                  <Button variant="quiet" size="sm" onClick={() => setRemoving(r)}>
                    지우기
                  </Button>
                )}
              </>
            ) : can(r) && !IN_MEETING ? (
              <Button variant="secondary" size="sm" onClick={() => setWho(r)}>
                등록하기
              </Button>
            ) : (
              <span className="text-caption text-ink-3">{IN_MEETING ? "회의 중 등록" : "본인이 등록"}</span>
            )}
          </li>
        ))}
      </ul>

      {who && (
        <EnrollSheet
          teamId={teamId}
          row={who}
          onClose={() => setWho(null)}
          onDone={(v) => {
            setRows((xs) => xs.map((x) => (x.memberId === who.memberId ? { ...x, voice: v } : x)));
          }}
        />
      )}

      <Sheet open={!!removing} onClose={() => setRemoving(null)} title="목소리 등록 지우기" side="bottom">
        <p className="text-body text-ink-2">{removing?.name} 님의 목소리 지문을 지울까요? 지우면 미티가 이 사람의 말을 이름 없이 받아 적어요. 다시 등록할 수 있어요.</p>
        <div className="mt-5 flex gap-2">
          <Button variant="secondary" className="flex-1" onClick={() => setRemoving(null)}>
            그대로 두기
          </Button>
          <Button variant="danger" className="flex-1" onClick={remove}>
            지우기
          </Button>
        </div>
      </Sheet>
    </>
  );
}

type Recording = { stop(): Promise<{ audio: Blob; seconds: number }>; cancel(): void };

// 마이크 소리를 녹음한다. onTick은 초마다(대략) 부른다.
function record(stream: MediaStream, onTick: (sec: number) => void): Recording {
  const recorder = new MediaRecorder(stream);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size) chunks.push(e.data);
  };
  const started = Date.now();
  const timer = window.setInterval(() => onTick(Math.floor((Date.now() - started) / 1000)), 250);
  const end = () => {
    clearInterval(timer);
    stream.getTracks().forEach((t) => t.stop());
  };
  recorder.start();
  return {
    stop: () =>
      new Promise((resolve) => {
        const seconds = Math.min(MAX_SECONDS, (Date.now() - started) / 1000);
        recorder.onstop = () => resolve({ audio: new Blob(chunks, { type: recorder.mimeType }), seconds });
        if (recorder.state !== "inactive") recorder.stop();
        end();
      }),
    cancel: () => {
      if (recorder.state !== "inactive") recorder.stop();
      end();
    },
  };
}

function EnrollSheet({ teamId, row, onClose, onDone }: { teamId: string; row: Row; onClose: () => void; onDone: (v: VoiceStatus) => void }) {
  const [s, dispatch] = useReducer(enrollReduce, undefined, initEnroll);
  const [mic, setMic] = useState<MediaFail | null>(null);
  const rec = useRef<Recording | null>(null);
  useEffect(() => () => rec.current?.cancel(), []);

  // 녹음 시작 버튼 터치 안에서 마이크를 연다
  const start = async () => {
    setMic(null);
    try {
      const { stream, ctx } = await openMedia();
      void ctx.close();
      rec.current = record(stream, (sec) => {
        dispatch({ type: "tick", seconds: sec });
        if (sec >= MAX_SECONDS) void finish();
      });
      dispatch({ type: "rec_start" });
    } catch (e) {
      setMic((e as { kind?: MediaFail }).kind ?? "other");
    }
  };

  const finish = async () => {
    const r = rec.current;
    if (!r) return;
    rec.current = null;
    dispatch({ type: "rec_stop" });
    const { audio, seconds } = await r.stop();
    if (seconds < MIN_SECONDS) return;
    try {
      const v = await api.enrollVoice(teamId, row.memberId, { consent: true, audio, seconds });
      dispatch({ type: "saved", seconds: Math.round(seconds) });
      onDone(v);
    } catch (e) {
      dispatch({ type: "fail", message: e instanceof ApiFail ? e.message : "등록하지 못했어요" });
    }
  };

  const close = () => {
    rec.current?.cancel();
    rec.current = null;
    onClose();
  };

  return (
    <Sheet open onClose={close} title={`${row.name} 님 목소리 등록`}>
      <p className="mb-4 text-caption text-ink-3">{s.step === "explain" ? "1단계: 동의" : s.step === "record" ? "2단계: 녹음" : "3단계: 결과"}</p>

      {s.step === "explain" && (
        <div>
          <h3 className="text-title-3 text-ink">무엇을 저장하나요</h3>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-body text-ink-2">
            <li>20초쯤 읽은 목소리에서 뽑은 특징 값(목소리 지문)을 이 팀 안에만 저장해요.</li>
            <li>회의에서 누가 말했는지 구분하는 데만 써요.</li>
            <li>목소리 지문은 민감한 개인정보예요. 동의해야 등록할 수 있어요.</li>
            <li>언제든 이 화면에서 지울 수 있어요.</li>
          </ul>
          <label className="mt-6 flex cursor-pointer items-start gap-3 rounded-control border border-line p-4">
            <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--brand)]" checked={s.consent} onChange={(e) => dispatch({ type: "consent", value: e.target.checked })} />
            <span className="text-body text-ink">위 내용을 읽었고, 목소리 지문을 저장하는 데 동의해요</span>
          </label>
          <Button block size="lg" className="mt-5" disabled={!s.consent} onClick={() => dispatch({ type: "next" })}>
            다음
          </Button>
        </div>
      )}

      {s.step === "record" && (
        <div>
          <p className="text-body text-ink-2">조용한 곳에서 아래 문장을 평소 말투로 읽어 주세요. {MIN_SECONDS}초 넘게 읽으면 돼요.</p>
          <p className="mt-4 rounded-control bg-surface-2 px-4 py-4 text-title-3 font-medium leading-relaxed text-ink">{READ_ALOUD}</p>
          <div className="mt-6 flex flex-col items-center">
            <p className="text-display tabular-nums text-ink" aria-live="polite">
              {s.seconds}
              <span className="text-title-3 text-ink-3">초</span>
            </p>
            {s.recording ? (
              <Button size="lg" variant="secondary" className="mt-4" onClick={finish}>
                <Square className="h-4 w-4" aria-hidden /> 끝내기
              </Button>
            ) : (
              <Button size="lg" className="mt-4" onClick={start}>
                <Mic className="h-4 w-4" aria-hidden /> 녹음 시작
              </Button>
            )}
            {!s.recording && s.seconds > 0 && s.seconds < MIN_SECONDS && <p className="mt-3 text-caption text-warn">조금 짧아요. {MIN_SECONDS}초 넘게 다시 읽어 주세요.</p>}
            {mic && (
              <p role="alert" className="mt-3 text-center text-caption text-danger">
                {MEDIA_TEXT[mic]}
              </p>
            )}
          </div>
        </div>
      )}

      {s.step === "saving" && <p className="py-10 text-center text-body text-ink-2">등록하는 중이에요</p>}

      {s.step === "done" && (
        <div className="py-6 text-center">
          <p className="text-title-3 text-ink">등록했어요</p>
          <p className="mt-1 text-body text-ink-2">{s.seconds}초를 썼어요. 다음 회의부터 미티가 {row.name} 님 목소리를 알아들어요.</p>
          <Button className="mt-6" onClick={close}>
            닫기
          </Button>
        </div>
      )}

      {s.step === "failed" && (
        <div className="py-6 text-center">
          <p role="alert" className="text-title-3 text-ink">
            등록하지 못했어요
          </p>
          <p className="mt-1 text-body text-ink-2">{s.message}</p>
          <div className="mt-6 flex justify-center gap-2">
            <Button variant="secondary" onClick={close}>
              닫기
            </Button>
            <Button onClick={() => dispatch({ type: "retry" })}>다시 녹음</Button>
          </div>
        </div>
      )}
    </Sheet>
  );
}
