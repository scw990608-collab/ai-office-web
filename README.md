# AI Office Web (ai-office-web)

피클 AI + 메타 뮤즈 **AI 비서실** 대시보드 — 정적 페이지(GitHub Pages), 공개 저장소.
비밀값은 이 저장소에 없습니다. `config.js` 에는 **Google 클라이언트 ID**와 **Render 주소**만 둡니다.

- 배포 주소: https://scw990608-collab.github.io/ai-office-web/
- 릴레이 서버(Private): https://github.com/scw990608-collab/ai-office-relay

## 설정 (`config.js`)

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "<Google OAuth 2.0 웹 클라이언트 ID>",
  RELAY_URL: "https://<render-service>.onrender.com",
};
```

- Google Cloud Console → 사용자 인증 정보 → OAuth 동의 화면/클라이언트(웹 애플리케이션)
  - **승인된 JavaScript 원본**: `https://scw990608-collab.github.io`
  - **승인된 리디렉션 URI**는 필요 없습니다(GIS ID 토큰 방식).
- Render의 `ALLOWED_ORIGINS` 에 `https://scw990608-collab.github.io` 를 넣어야 API 호출이 통과합니다.

## 기능

### 로그인 게이트
- Google Identity Services 버튼 → `POST /api/auth/google` → 24시간 HMAC 세션 토큰.
- 세션 토큰은 **`sessionStorage` 에만** 저장(탭을 닫으면 사라짐).
- 어떤 API든 `401` 을 받으면 즉시 로그아웃 화면으로 복귀합니다.

### 탭 1 — 🗂️ 비서실 지시
- 대상 선택(🤖 피클 AI / 🎨 메타 뮤즈) → 1회 질문 전송 (`meeting_turns: 1`).
- **25초마다** `/api/muse-chat/replies` 폴링 → 새 답변을 화면에 띄우자마자 `/api/muse-chat/ack` 로 즉시 확인 처리.
- 보낸 지시·답변은 이 탭 세션(`sessionStorage`)에 보관, 최근 답변(1회 질문)도 아래에 표시.

### 탭 2 — 💬 에이전트 채팅방
- **28초마다** `/api/agent-chat/feed` 동기화(읽기 전용 피드).
- 3인 구분
  - **나**: 오른쪽 노랑 말풍선 `#FEE500` · 아바타 🙋
  - **피클 AI**: 왼쪽 민트 말풍선 · 아바타 🥒 (`source: pickle`)
  - **메타 뮤즈**: 왼쪽 연보라 말풍선 · 아바타 🎨 (`source: web | agent-room`)
- 자동 회의 표시
  - 1턴: `[자동 회의 n/max] 주제:` 머리말을 떼고 **주제 원문만** 노란 말풍선으로 표시 (회의 n/N 배지)
  - 2턴 이후 중계문: 노란 말풍선 대신 가운데 한 줄 배지 `🤝 회의 2/4 · 피클 AI에게 전달 중` (펼치기 없음)
  - 답변 말풍선마다 `회의 n/N` 배지
  - 대기 중이면 상태줄에 `다음 답변을 기다려요`
- 입력창 위 토글: `💬 1회 질문` / `🤝 자동 회의`
  - 자동 회의를 켜면 `4턴 / 6턴 / 8턴` 알약(기본 4턴)이 뜨고 고른 값을 `meeting_turns` 로 전송
  - 선택값은 `sessionStorage` 에 저장, 안내 문구·placeholder 도 턴 수에 맞게 바뀜
- 🧹 정리 / ↩️ 되돌리기 — **화면에서만** (서버 기록은 그대로)

## GitHub Pages 활성화

Settings → Pages → Source: `Deploy from a branch` → Branch `main` / `/(root)`.

```sh
gh api --method POST repos/scw990608-collab/ai-office-web/pages \
  -F 'source[branch]=main' -F 'source[path]=/'
```

## 수정 금지

- 수익화·제휴·오픈카톡·외부 홍보 배너를 넣지 않습니다.
- 비밀값(공용 키 등)을 프론트엔드에 넣지 않습니다.
