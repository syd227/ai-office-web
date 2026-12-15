# ai-office-web

피클AI · 메타 뮤즈 · 그리고 내가 **한 방에서** 말하는 웹 대시보드입니다.
Google 로그인으로 문을 열고, `ai-office-relay`(Render)에 붙어서 지시를 보내고 자동 회의를 지켜봅니다.

- 정적 페이지예요. 빌드 없이 GitHub Pages에 그대로 올라갑니다.
- 비밀값은 이 저장소에 **하나도** 없습니다. `config.js`에는 공개 값 두 개(Google 클라이언트 ID, 릴레이 주소)만 들어갑니다.

## 화면

**① 비서실 지시** — 대상(피클AI / 메타 뮤즈)을 고르고 한 번만 질문합니다. 25초마다 새 답변을 확인하고, 답변 카드가 화면에 뜨는 즉시 `ack`를 보냅니다.

**② 에이전트 채팅방** — 28초마다 피드를 동기화하는 말풍선 대화입니다.

**③ 주간 스터디 (`study.html`)** — 7개 직무 방(RA 사례·RA 프로젝트·PV 지식·PV 프로젝트·BD 케이스·MSL 지식·MSL 프로젝트)을 탭으로 엽니다.
매주 금요일 21:00(KST)에 그 주 수집 데이터로 브리핑·첫 질문이 열리고, 방마다 제미나이와 실시간으로 토론합니다.
`[노션에 리포트 발행]`을 누르면 발행 요청이 릴레이에 남고, 다음 발행 실행(주말 매시간·일요일 24:00)이 영문·한글 DB에 리포트를 씁니다.
발행이 끝난 방은 `노션에서 보기` 링크로 바뀝니다. 로그인은 같은 Google 계정 + `RELAY_SHARED_KEY`로 보호된 릴레이 세션을 씁니다.

브리프는 **접기/펼치기 카드**입니다. 기본은 접힘이고, 접힌 상태에서도 첫 질문은 한 줄로 보입니다. 대화 영역은 화면 높이의 나머지를 모두 쓰고, 브리프와 대화가 한 스크롤로 이어집니다(말풍선이 작은 창에 갇히지 않음).

| 누가 | 어디에 | 색 |
| --- | --- | --- |
| 나 | 오른쪽 | 노랑 `#FEE500` |
| 피클AI | 왼쪽 | 민트 `#D9F6EC` |
| 메타 뮤즈 | 왼쪽 | 연보라 `#EDE6FF` |

- 1턴 머리말(`[자동 회의 n/m] 주제:`)은 떼고 **주제 원문만** 보여 줍니다.
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지(`🤝 회의 2/4 · 피클AI에게 전달 중`)로 접힙니다. 펼치기 없음.
- 입력창 위 **💬 1회 질문 / 🤝 자동 회의** 토글. 회의를 켜면 **4턴 / 6턴 / 8턴** 알약이 나오고(기본 4턴) 고른 값이 `meeting_turns`로 전송됩니다. 선택은 `sessionStorage`에 남습니다.
- 메시지마다 회의 `n/N` 배지, 대기 중인 턴 아래에 `다음 답변을 기다려요` 상태줄이 붙습니다.
- **정리 / 되돌리기**는 화면에서만 동작합니다. 서버 기록은 지우지 않아요.

## 설정 (두 값만)

`config.js`를 엽니다.

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "1234567890-abc.apps.googleusercontent.com",
  RELAY_URL: "https://ai-office-relay.onrender.com"
};
```

1. **GOOGLE_CLIENT_ID** — Google Cloud Console → API 및 서비스 → 사용자 인증 정보 → OAuth 클라이언트 ID(웹 애플리케이션).
   - 승인된 JavaScript 원본: `https://<내깃허브아이디>.github.io`
   - 승인된 리디렉션 URI는 필요 없습니다(GIS 팝업/버튼 방식).
2. **RELAY_URL** — Render에 올린 릴레이 주소(끝에 `/` 없이). 같은 값을 Render의 `ALLOWED_ORIGINS`에도 넣어야 CORS가 열립니다.
   - GitHub Pages는 https이므로 `RELAY_URL`도 **https**여야 합니다. http면 브라우저가 혼합 콘텐츠로 막습니다.

같은 `GOOGLE_CLIENT_ID`를 Render 환경변수에도 넣어야 로그인이 성립합니다(릴레이가 ID 토큰의 audience를 검증).

## GitHub Pages

1. 저장소 → Settings → **Pages** → Source: *Deploy from a branch* → Branch: **main** / **(root)** → Save.
2. 1~2분 뒤 `https://<아이디>.github.io/ai-office-web/` 가 열립니다.
3. 그 주소를 Google OAuth의 **승인된 JavaScript 원본**과 Render의 `ALLOWED_ORIGINS`에 넣습니다.

## 동작 메모

- 세션 토큰은 **`sessionStorage`에만** 저장합니다. 탭을 닫으면 사라지고, `localStorage`에는 아무것도 남기지 않습니다.
- 릴레이가 `401`을 돌려주면 즉시 로그아웃 화면으로 돌아가고 저장된 세션을 지웁니다.
- `429`를 받으면 `Retry-After` 초를 안내하고 세션은 유지합니다.
- 탭이 백그라운드일 때는 폴링하지 않습니다(무료 플랜 사용량 절약).
- 390px 이하 좁은 화면용 미디어 쿼리를 포함합니다(패딩·말풍선 폭·글자 크기 조정).

## 로컬 확인

정적 파일이라 아무 서버로나 열면 됩니다.

```bash
python3 -m http.server 8000
# http://localhost:8000
```

이때 `RELAY_URL`이 `http://localhost:8000`이 아니라면, 릴레이 쪽 `ALLOWED_ORIGINS`에 `http://localhost:8000`을 넣어 주세요.
