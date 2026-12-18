# 11/14 지연 500ms: Soniox 확정 전 글자가 말을 얼마나 늦게 따라오나 (max_non_final_tokens_duration_ms 바꿔 보기). 결과는 docs/plan/latency-500-2026-11-13.md 0-2절
#   docker run --rm --entrypoint python -v $PWD/voice:/app/voice -v $PWD/tests/fixtures/real-wake:/fx:ro --env-file .env.rehearsal meety-voice:<판> eval/soniox_nonfinal_lag.py 0,360,700,1500 k-perm,k-model
# Soniox 실시간: 말이 멎은 때 아직 확정 안 된 글자(non-final)가 말을 얼마나 따라왔나. max_non_final_tokens_duration_ms를 바꿔 본다
import asyncio, json, sys, time, re
sys.path.insert(0, "/app/voice")
import numpy as np, soundfile as sf, websockets
import stt_soniox
CLIPS = sys.argv[2].split(",")
async def run(clip, nf):
    a, sr = sf.read(f"/fx/{clip}.wav", dtype="int16")
    pcm = np.concatenate([a, np.zeros(sr * 2, np.int16)]).tobytes()  # 2초 침묵
    cases = {c["id"]: c for c in json.load(open("/fx/cases.json"))["cases"]}
    end = cases[clip]["humanEnd"]
    hdr = {"Authorization": f"Bearer {stt_soniox.api_key()}"}
    async with websockets.connect(stt_soniox.URL, additional_headers=hdr) as ws:
        cfg = {"model": stt_soniox.MODEL, "audio_format": "pcm_s16le", "sample_rate": 16000, "num_channels": 1, "language_hints": ["ko"], "enable_endpoint_detection": False}
        if nf: cfg["max_non_final_tokens_duration_ms"] = nf
        await ws.send(json.dumps(cfg))
        t0 = time.monotonic(); seen = []
        async def rx():
            fin, non = "", ""
            async for m in ws:
                d = json.loads(m)
                if d.get("error_code"): seen.append(("err", d.get("error_message"))); return
                for t in d.get("tokens", []):
                    if t["text"] in ("<fin>", "<end>"): continue
                    if t.get("is_final"): fin += t["text"]
                non = "".join(t["text"] for t in d.get("tokens", []) if not t.get("is_final") and t["text"] not in ("<fin>","<end>"))
                seen.append((time.monotonic() - t0, fin + non))
                if d.get("finished"): return
        task = asyncio.create_task(rx())
        for k in range(0, len(pcm), 2048):
            await asyncio.sleep(max(0, t0 + k / 32000 - time.monotonic()))
            if task.done(): break
            try: await ws.send(pcm[k:k + 2048])
            except Exception: break
        try:
            await ws.send(""); await asyncio.wait_for(task, 10)
        except Exception: pass
    full = re.sub(r"[\s\W]", "", seen[-1][1]) if seen and seen[-1][0] != "err" else ""
    if seen and seen[0][0] == "err": return {"clip": clip, "nf": nf, "err": seen[0][1]}
    # 말 끝 때 글자 비율, 끝 글자까지 다 나온 때 (말 끝 기준 ms)
    at_end = max([x for x in seen if x[0] <= end + 0.2] or [(0, "")], key=lambda x: x[0])[1]
    cov = len(re.sub(r"[\s\W]", "", at_end)) / max(1, len(full))
    done = next((x[0] for x in seen if len(re.sub(r"[\s\W]", "", x[1])) >= len(full) * 0.95), None)
    return {"clip": clip, "nf": nf, "cov_at_end+200": round(cov, 2), "full95_ms_after_end": round((done - end) * 1000) if done else None, "text": seen[-1][1][-20:]}
async def main():
    for nf in [int(x) if x != "0" else 0 for x in sys.argv[1].split(",")]:
        for c in CLIPS:
            print(json.dumps(await run(c, nf), ensure_ascii=False), flush=True)
asyncio.run(main())
