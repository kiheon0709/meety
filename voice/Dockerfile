# 미티 음성 서버, 리눅스 CPU 판 (4번 실시간 세션 11/10). 짓기: docker build -t meety-voice:dev voice
# 받아쓰기와 목소리는 Soniox(클라우드), 말 끝 판단과 화자 구분은 이 컨테이너 CPU. 맥 MLX 없음.
# 띄우기: docker run -p 8804:8804 -e SONIOX_API_KEY=… -e VOICE_INTERNAL_TOKEN=… meety-voice:dev
FROM python:3.12-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 \
    HF_HOME=/models/hf VOICE_ECAPA_DIR=/models/ecapa \
    MEETY_STT=soniox MEETY_TTS=soniox VOICE_SPEAKER_MODEL=ecapa \
    # 작은 모델(Silero, ECAPA)에 torch가 코어 수만큼 스레드를 띄우면 CPU를 헛돈다: 회의 하나 58% → 9%로 (11/10 잼, docs/plan/realtime-load-2026-11-10.md)
    OMP_NUM_THREADS=1 MKL_NUM_THREADS=1
RUN apt-get update && apt-get install -y --no-install-recommends libsndfile1 libgomp1 && rm -rf /var/lib/apt/lists/*
RUN pip install --index-url https://download.pytorch.org/whl/cpu torch==2.5.1 torchaudio==2.5.1
COPY requirements-server.txt /tmp/req.txt
RUN pip install -r /tmp/req.txt
# 모델을 이미지에 미리 받는다 (켤 때 내려받지 않게): Smart Turn ONNX 8MB, ECAPA 약 80MB. Silero는 패키지 안에 있다
RUN python -c "from huggingface_hub import hf_hub_download; hf_hub_download('pipecat-ai/smart-turn-v3', 'smart-turn-v3.2-cpu.onnx')" \
 && python -c "from speechbrain.inference.speaker import EncoderClassifier; EncoderClassifier.from_hparams(source='speechbrain/spkrec-ecapa-voxceleb', savedir='/models/ecapa', run_opts={'device':'cpu'})" \
 && python -c "from silero_vad import load_silero_vad; load_silero_vad()"
RUN useradd -m -u 10001 meety && mkdir -p /app/voice /app/data && chown -R meety /app /models
WORKDIR /app/voice
COPY --chown=meety . /app/voice
USER meety
EXPOSE 8804
HEALTHCHECK --interval=10s --timeout=3s --start-period=60s CMD python -c "import urllib.request;urllib.request.urlopen('http://127.0.0.1:8804/status',timeout=2)"
CMD ["uvicorn", "server:app", "--host", "0.0.0.0", "--port", "8804"]
