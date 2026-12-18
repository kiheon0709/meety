# 배포

조각마다 이미지를 따로 짓습니다.

| 조각 | 이미지 | 하는 일 |
| --- | --- | --- |
| 웹 앱 | 루트 `Dockerfile` | 화면, 로그인, `/api/v1`, 자료 올리기와 사실 뽑기 |
| 표 만들기 | 루트 `Dockerfile --target migrate` | 배포마다 웹보다 먼저 한 번 |
| 실시간 작업자 | `services/realtime/Dockerfile` | 폰과 노트북 연결, 회의 중 두뇌, 회의 뒤 정리, 디스코드 봇 |
| 음성 서버 | `voice/Dockerfile` | 말 끝 판단, 화자 구분, 받아쓰기와 목소리(Soniox) 중계 |
| Postgres | `postgres:16-alpine` | 계정, 팀, 회의, 기록, 자료에서 뽑은 사실, 사용량 |

## 도커로 띄우기

`.env.local`에 키를 넣은 뒤 차례로 실행합니다.

```bash
bash scripts/rehearsal-env.sh
```

비밀값을 무작위로 만들고 키를 옮겨 `.env.rehearsal`을 만듭니다. 저장소에는 올라가지 않습니다.

```bash
RT_INTERNAL_URL=http://rt:8904 docker compose --profile full up -d --build
```

`http://localhost:3205`에서 가입하고 회의를 엽니다. 끄려면 `docker compose --profile full down`입니다.

베타 때는 맥미니 한 대에서 돌렸습니다. 앞단에 Caddy를 두고 터널로 https 주소 하나만 열었습니다(`deploy/macmini/`).
