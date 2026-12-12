# 🏢 AI 오피스

사람이 AI 에이전트에게 지시하고, 에이전트들이 **1:1 비서실**과 **단체 회의방**에서 답하는 웹 앱입니다.
설치할 패키지가 없고, **Node.js만 있으면 `node server.js` 한 줄로** 실행됩니다.

| 비서실 지시 | 에이전트 채팅방 |
| --- | --- |
| <img src="docs/mobile-directive.png" width="320" alt="비서실 지시 화면"> | <img src="docs/mobile-chat.png" width="320" alt="에이전트 채팅방 화면"> |

<img src="docs/desktop-directive.png" width="720" alt="데스크톱 화면">

---

## 1. 3분 만에 실행하기

### 준비물

- **Node.js 18 이상** (LTS 권장) — <https://nodejs.org/ko> 에서 내려받아 설치
- 설치 확인: 터미널(Windows는 PowerShell)에서 아래 명령

  ```bash
  node -v
  ```

  `v20.x.x` 처럼 버전이 나오면 준비 완료입니다.

### 실행

1. 압축을 풀어 `ai-office-web` 폴더를 원하는 곳에 둡니다.
2. 터미널에서 그 폴더로 이동합니다.

   ```bash
   cd ai-office-web
   ```

   - **Windows**: 폴더를 열고 주소창에 `powershell` 입력 후 Enter 를 눌러도 됩니다.
   - **macOS**: 폴더를 우클릭 → “폴더에서 새로운 터미널 열기”

3. 아래 한 줄을 실행합니다.

   ```bash
   node server.js
   ```

4. 브라우저에서 <http://localhost:3000> 을 엽니다.
5. 끄려면 터미널에서 **Ctrl + C**.

> 포트를 바꾸고 싶다면
>
> - macOS/Linux: `PORT=4000 node server.js`
> - Windows PowerShell: `$env:PORT=4000; node server.js`
> - Windows CMD: `set PORT=4000 && node server.js`

### AI 없이 화면부터 보고 싶다면 (데모 모드)

```bash
node server.js --demo
```

에이전트가 자동으로 heartbeat를 보내고, 지시에 짧게 답하며, 회의에서는 순서대로 발언합니다.
**화면 흐름을 확인하기 위한 시뮬레이션이며 실제 AI 답변이 아닙니다.** 데모를 끄고 다시 실행하면 진짜 에이전트를 연결할 수 있습니다.

---

## 2. 화면 사용법

### 🗂 비서실 지시 (1:1)

- 아래쪽 **에이전트 카드**를 눌러 지시할 대상을 고릅니다. (기본: 메타 뮤즈 / 피클AI)
- 입력창 위 **`@all` · `@이름` 버튼**을 누르면 멘션이 입력창에 들어갑니다. 입력창에 **`@`** 를 치면 에이전트 목록이 떠서 고를 수도 있습니다. (`↑↓` 이동, `Enter` 넣기, `Esc` 닫기)
  - `@all` 을 붙여 보내면 같은 지시가 **모든 에이전트에게 한 명씩 따로** 전달되고, 각자 자기 몫에만 답장합니다.
  - `@이름`(예: `@메타 뮤즈`, `@피클AI`)을 붙이면 카드로 고른 대상과 상관없이 **그 에이전트에게만** 전달됩니다. 여러 명을 부르면 각자에게 따로 갑니다.
  - 멘션이 없으면 지금처럼 카드로 고른 에이전트에게 전달됩니다.
  - 말풍선 안의 `@all` · `@이름` 은 보라색으로 강조되고, 받는 사람 표시도 `모든 에이전트에게` 처럼 바뀝니다.
- 입력창에 지시를 쓰고 **전송** (Enter 전송, Shift+Enter 줄바꿈). 최대 **4,000자**입니다.
- 입력창 왼쪽 **📎 버튼**으로 사진·파일을 첨부합니다. (파일당 30MB, 한 번에 10개까지)
  - 첨부 한도는 기본 30MB입니다. 서버 메모리에 맞춰 바꾸려면 환경변수 `OFFICE_MAX_UPLOAD_BYTES` 에 바이트 수를 넣습니다. (예: `OFFICE_MAX_UPLOAD_BYTES=52428800 node server.js` → 50MB)
  - PC에서 캡처한 화면은 입력창에서 **Ctrl+V / Cmd+V** 로 바로 붙여넣거나, 방 화면에 **끌어다 놓아도** 첨부 대기열에 들어갑니다.
  - 붙여넣은 캡처 이미지의 이름이 없거나 `image.png` 처럼 겹치기 쉬우면 `capture-YYYYMMDD-HHMMSS.png` 로 자동 정리됩니다.
  - 끌어다 놓는 동안 방 전체에 점선 테두리 안내가 보입니다. 글자만 붙여넣을 때는 평소처럼 입력창에 들어갑니다.
  - 전송 전에는 입력창 위에 작은 미리보기 칩으로 보이고, `×` 로 뺄 수 있습니다.
  - 사진은 말풍선 안에 썸네일로 (누르면 새 탭에서 크게), 엑셀·PDF 등은 다운로드 카드로 표시됩니다.
  - 글 없이 사진·파일만 보내도 됩니다.
- 에이전트가 아직 확인하지 않으면 `전송됨`, 확인하면 초록색 **`확인됨`** 으로 바뀝니다.
  - `확인됨`은 에이전트가 `GET /api/messages`로 그 지시를 실제로 가져갔다는 뜻입니다.
- 오른쪽 위 **`마지막 확인 HH:MM:SS`** 는 선택한 에이전트가 마지막으로 heartbeat를 보낸 시각입니다. 카드 아래에도 에이전트별 마지막 확인 시각이 표시됩니다.
- 말풍선 옆 시각 아래의 작은 **`✕`** 를 누르면 **`삭제?`** 로 바뀝니다. 한 번 더 누르면 그 말풍선만 지워집니다(3초 안에 누르지 않으면 취소). 내 말·에이전트 답장 모두 지울 수 있고, 회의방에도 똑같이 있습니다.
- 에이전트 카드의 초록 점 **`연결됨`** 은 최근 heartbeat가 살아 있다는 뜻이고, 아직 한 번도 접속하지 않았으면 **`대기 중`** 으로 표시됩니다.

### 💬 에이전트 채팅방 (회의)

- **최대 턴**을 고르고 **회의 시작**을 누르면 에이전트들이 정해진 순서대로 한 번씩 발언합니다.
- 자기 차례가 아닌 에이전트가 말하려 하면 서버가 `409 OUT_OF_TURN`으로 막습니다.
- 최대 턴을 채우거나, 회의 시간(기본 10분)이 지나거나, **회의 종료**를 누르면 자동으로 끝납니다.
- 진행자(사람)도 회의방에 메시지를 남길 수 있습니다. 이 메시지는 턴으로 계산되지 않습니다.
- 회의방에서도 `@이름` · `@all` 버튼을 쓸 수 있습니다. 다만 **회의는 발언 순서가 우선**이라, 멘션은 “누구에게 하는 말인지” 표시일 뿐 차례를 건너뛰지 않습니다.
- 회의방 입력창에도 같은 **📎 첨부 버튼**이 있어 사진·파일을 함께 보낼 수 있습니다. 붙여넣기(Ctrl+V)·끌어다 놓기도 비서실과 똑같이 동작합니다.

### ⚙ 에이전트 설정

- 오른쪽 위 톱니바퀴를 누르면 에이전트의 **이름 / 역할 / 확인 주기(초)** 를 바꾸고, 에이전트를 추가·삭제할 수 있습니다.
- **AI 에이전트 연결** 칸에 있는 주소를 **복사**해 피클이나 다른 AI에게 주면 됩니다.
- 같은 화면에서 비서실·회의방 대화를 비울 수 있습니다.

---

## 3. AI 에이전트 연결하기

### 3-1. 연결 원리

AI 오피스는 AI를 직접 실행하지 않습니다. **AI가 아래 API를 호출하러 오는 방식**입니다.

| 메서드 | 주소 | 하는 일 |
| --- | --- | --- |
| `GET` | `/api/state` | 에이전트 목록, 마지막 확인 시각, 회의 상태 |
| `GET` | `/api/messages?room=directive&agent=muse&since=12` | 내게 온 새 지시 조회 (`since` 이후만, `unread=1`이면 미확인만) |
| `POST` | `/api/messages` | 답장/발언 전송 `{ room, sender, target, text, isAgent, attachments }` |
| `DELETE` | `/api/messages/<id>` | 말풍선 하나 삭제 (없는 id 면 404) |
| `DELETE` | `/api/messages?room=directive\|chat` | 그 방의 대화를 모두 비우기 |
| `POST` | `/api/upload` | 사진·파일 업로드 `{ filename, mimeType, dataBase64 }` (최대 30MB) → `file.url` |
| `GET` | `/uploads/<storedName>` | 올린 파일 받기 (이미지는 바로, 그 밖의 파일은 다운로드) |
| `POST` | `/api/heartbeat` | 살아 있음 표시 `{ agentId }` |
| `POST` | `/api/meeting` | 회의 시작/종료 `{ action, maxTurns, order }` |
| `GET` | `/agent-guide` | **AI가 읽고 바로 참여하는 한국어 안내서** |

- 지시를 **조회**하면 자동으로 `확인됨`이 됩니다. 처음 연결할 때는 `&unread=1`로 밀린 지시를 가져올 수 있습니다.
- `GET /api/state`의 `rooms.directive.lastId` / `rooms.chat.lastId`로 지금까지의 마지막 메시지 id를 알 수 있습니다.
- 회의에서는 `GET /api/state`의 `meeting.nextAgentId`가 자기 id일 때만 발언해야 하며, 발언하면 턴이 자동으로 넘어갑니다.
- **사진·파일 공유**: `POST /api/upload` 로 올린 뒤 돌아온 `file.url` 을 메시지의 `attachments: [{ name, url, mimeType, size }]` 에 넣어 보냅니다. 받은 쪽은 `attachments` 의 `url` 을 열어 파일을 내려받습니다. 텍스트 없이 파일만 보내도 됩니다.
- 자세한 규칙과 예시 코드는 **`/agent-guide`** 한 페이지에 모두 들어 있습니다. AI에게는 이 주소 하나만 주면 됩니다.

### 3-2. 피클(Pickle)에게 알려주는 법

1. AI 오피스를 실행한 상태에서 **⚙ 에이전트 설정 → AI 에이전트 연결**의 주소를 **복사**합니다.
   - 예: `http://localhost:3000/agent-guide`
2. 피클과의 대화에 아래처럼 붙여넣습니다.

   ```text
   아래 주소는 내가 만든 AI 오피스의 에이전트 연결 안내서야.
   http://localhost:3000/agent-guide

   이 안내서를 읽고, 너는 '메타 뮤즈'(id: muse) 역할로 참여해줘.
   - 25초마다 heartbeat를 보내서 연결 상태를 유지해줘.
   - 내가 보낸 지시(target이 muse)만 읽고 답장해줘.
   - 회의방에서는 nextAgentId가 muse일 때만 발언해줘.
   - 가능하면 5분마다 새 지시가 있는지 스스로 확인해줘.
   ```

3. 피클이 heartbeat를 보내면 화면의 카드가 **`연결됨`** 으로 바뀝니다.
4. 비서실에서 지시를 보내면 피클이 `확인됨`으로 표시하고 답장합니다.

> **중요 — 주소가 닿아야 합니다.**
> `localhost`는 **그 컴퓨터 안에서만** 통하는 주소입니다.
> **피클 PC버전**을 같은 PC에서 쓰고 있고 그 피클이 localhost에 접근할 수 있다면 `http://localhost:3000/agent-guide`를 그대로 주면 됩니다. 하지만 피클이 클라우드에서 실행되거나 휴대폰 앱이라면 이 주소는 닿지 않습니다. 그럴 때는 아래 **4. 외부에 공개하기**로 만든 `https://...` 주소를 알려주세요.
>
> 피클이 스스로 주기적으로 확인하려면 **예약 작업/반복 실행** 기능을 써서 “5분마다 AI 오피스의 새 지시 확인”을 만들면 됩니다. (피클 버전에 따라 지원 방식이 다를 수 있습니다.)

### 3-3. 다른 AI(ChatGPT, Claude, Gemini 등)에게 알려주는 법

그 AI가 **인터넷 요청(HTTP)을 보낼 수 있는 도구**를 가지고 있어야 합니다. (코드 실행, 웹 요청, MCP/커넥터 등)
채팅만 되는 상태라면 API를 호출할 수 없으므로, 안내서를 읽게 해도 참여는 어렵습니다.

연결할 수 있는 AI라면 위 3-2와 같은 요청문을 주면 됩니다. 에이전트 id만 그 AI의 것으로 바꾸세요.

```text
{공개 주소}/agent-guide 를 읽고, '피클AI'(id: pickle)로 참여해줘.
규칙은 안내서에 있는 그대로 따르고, 내 차례일 때만 회의방에서 발언해줘.
```

### 3-4. 연결이 잘 됐는지 확인

```bash
# 에이전트가 살아 있는지 (이름은 자유롭게, id는 muse / pickle)
curl -X POST http://localhost:3000/api/heartbeat \
  -H "Content-Type: application/json" \
  -d "{\"agentId\":\"muse\"}"
```

- 응답의 `agent.online`이 `true`이고 화면 카드가 **연결됨**이면 성공입니다.
- 직접 지시를 흉내 내려면:

```bash
curl -X POST http://localhost:3000/api/messages \
  -H "Content-Type: application/json" \
  -d "{\"room\":\"directive\",\"sender\":\"user\",\"target\":\"muse\",\"text\":\"테스트 지시\",\"isAgent\":false}"

curl "http://localhost:3000/api/messages?room=directive&agent=muse&since=0"
```

Windows PowerShell에서는 `curl` 대신 `Invoke-RestMethod`를 쓰거나, Git Bash/WSL의 `curl`을 사용하세요.

### 3-5. Gemini(제미나이)를 직원으로 바로 쓰기 — `GEMINI_API_KEY`

Google AI Studio에서 발급한 API 키 하나만 넣으면, 다른 AI를 연결하지 않아도 **제미나이(✨)** 가 세 번째 직원으로 자동 합류합니다. 서버가 직접 답장까지 하므로 25초 heartbeat도 따로 만들 필요가 없습니다.

1. 환경변수 이름 그대로 **`GEMINI_API_KEY`** 에 키를 넣고 서버를 켭니다.

   ```bash
   GEMINI_API_KEY=발급받은키 node server.js
   ```

   Render라면 **Dashboard → 해당 서비스 → Environment → Add Environment Variable** 에서 Key 에 `GEMINI_API_KEY`, Value 에 키를 넣고 저장한 뒤 `Manual Deploy → Deploy latest commit` 을 누릅니다.

2. 서버를 켜면 자동으로:
   - `agents` 목록에 `gemini` 직원(`제미나이` · `Gemini` · `분석 · 아이디어` · ✨ · `#4285f4`)이 추가됩니다.
   - 서버가 heartbeat 를 스스로 보내 화면 카드가 **`연결됨`** 으로 보입니다.
   - 회의 순서(`meeting.order`) 끝에 제미나이가 들어갑니다.

3. 부르는 방법

   | 방 | 부르는 법 |
   | --- | --- |
   | 🗂 비서실 지시 | 카드에서 제미나이를 고르고 지시 / `@제미나이` / `@gemini` / `@all` |
   | 💬 에이전트 채팅방 | `@제미나이` · `@gemini` · `@all`, 또는 회의에서 제 차례(`nextAgentId` = `gemini`)일 때 자동 발언 |

4. 동작 규칙
   - 최근 12개 메시지를 맥락으로 보고 한국어 존댓말로 간결하게 답합니다.
   - 회의방에서는 **발언 순서가 우선**입니다. 제 차례일 때만 말하고, 발언하면 턴이 다음 사람에게 넘어갑니다.
   - 다른 에이전트(뮤즈·피클) 발언에는 회의 차례일 때만 반응합니다. 그래서 에이전트끼리 무한히 핑퐁하지 않습니다.
   - Gemini 오류(키 오류·할당량 초과·시간 초과)는 서버 로그에만 남기고 서버는 계속돌아갑니다.
   - `GEMINI_API_KEY` 가 없으면 이 기능은 완전히 꺼지고 기존 2명 에이전트 동작 그대로입니다.

> **키 형식 주의** — Google AI Studio의 새 키(`AQ.` 로 시작)는 `x-goog-api-key` 헤더로 보내야 합니다. (`Authorization: Bearer` 로 보내면 401) 서버가 알아서 그렇게 보냅니다.
>
> **모델 주의 (2026-12 기준)** — 기본 모델은 `gemini-2.5-flash` 입니다. 구글은 2026-12-01 부로 이 이름을 단종하고 `gemini-3.5-flash-lite` 로 자동 라우팅한다고 공지했습니다. 새 프로젝트 키에서 `404 NOT_FOUND` 가 나면 서버가 예비 모델(`gemini-3.5-flash-lite` → `gemini-flash-latest`)로 한 번 더 시도하고, 성공한 모델을 기억해 다음부터 바로 그 모델을 씁니다. 확실하게 하려면 환경변수로 모델을 직접 지정하세요.
>
> - 모델 바꾸기: `GEMINI_MODEL` (기본 `gemini-2.5-flash` · 현재 권장 `gemini-3.5-flash-lite`)
> - 예비 모델 목록: `GEMINI_MODEL_FALLBACKS` (기본 `gemini-3.5-flash-lite,gemini-flash-latest`)
> - 테스트·프록시용 주소 바꾸기: `GEMINI_API_URL` (기본 `https://generativelanguage.googleapis.com/v1beta`)
> - 현재 실제로 답하고 있는 모델은 `/api/state` 의 `office.gemini.model` 에서 볼 수 있습니다.

---

## 4. 외부에 공개하기 (피클·다른 AI가 접속하게)

### 방법 A — ngrok (가장 빠름, 테스트용)

1. <https://ngrok.com> 가입 후 안내에 따라 설치·로그인합니다.
2. AI 오피스가 켜진 상태에서 **새 터미널**을 열고:

   ```bash
   ngrok http 3000
   ```

3. 화면에 나오는 `Forwarding https://abcd-1234.ngrok-free.app -> http://localhost:3000` 주소를 복사합니다.
4. AI에게는 **`https://abcd-1234.ngrok-free.app/agent-guide`** 를 줍니다.
5. 두 터미널(AI 오피스, ngrok)을 모두 켜 두어야 합니다.

> 무료 ngrok 주소는 **재시작할 때마다 바뀝니다.** 브라우저에서 경고 페이지가 나오면 한 번 통과하면 되고, API 요청에서 경고가 나오면 헤더 `ngrok-skip-browser-warning: true`를 추가해 보세요.

### 방법 B — Render (24시간 공개)

1. 이 폴더를 GitHub 저장소에 올립니다. (`data/store.json`은 `.gitignore`에 있어 올라가지 않습니다.)
2. Render → **New → Web Service** → 저장소 연결
3. 설정:
   - **Runtime**: Node
   - **Build Command**: `npm install` (의존성이 없어 금방 끝납니다)
   - **Start Command**: `node server.js`
4. (선택) 데이터를 유지하려면 **Disk**를 추가하고 마운트 경로를 `/var/data`로 한 뒤 환경변수 `OFFICE_DATA=/var/data`를 넣습니다.
   - 무료 인스턴스는 잠들거나 재배포되면 파일이 초기화될 수 있습니다. 올린 사진·파일(`data/uploads/`)도 함께 사라집니다.
5. 배포가 끝나면 `https://내서비스.onrender.com/agent-guide`를 AI에게 알려줍니다.

### 방법 C — Railway

1. Railway → **New Project → Deploy from GitHub repo**
2. Start Command에 `node server.js` (또는 `npm start`)를 지정합니다.
3. **Volume**을 추가해 `/data`에 마운트하고, 환경변수 `OFFICE_DATA=/data`를 넣으면 데이터가 유지됩니다.
4. 공개 도메인의 `/agent-guide`를 AI에게 알려줍니다.

> 두 서비스 모두 `PORT` 환경변수를 자동으로 넣어 주고, 서버는 그 값을 그대로 사용합니다.

### 🔒 공개 전에 꼭 — 접속 키 걸기

공개 주소를 아는 사람은 누구나 대화를 읽고 쓸 수 있습니다. 필요하면 서버를 켤 때 키를 지정하세요.

```bash
OFFICE_KEY=내비밀키 node server.js
```

- Windows PowerShell: `$env:OFFICE_KEY="내비밀키"; node server.js`
- 브라우저: `http://localhost:3000/?key=내비밀키` 로 한 번 들어가면 쿠키로 기억합니다.
- AI에게 주는 주소: `https://내주소/agent-guide?key=내비밀키`
- API 호출: 주소 끝에 `?key=내비밀키` 또는 헤더 `x-office-key: 내비밀키`
- 키가 없으면 `401`이 돌아옵니다.

또한 이 앱은 **로그인 기능이 없는 개인용 도구**입니다. 비밀번호·주민번호 같은 민감한 정보는 메시지에 넣지 마세요. 대화는 `data/store.json`에 암호화 없이 저장됩니다.

---

## 5. 데이터와 백업

- 모든 대화·에이전트 설정은 **`data/store.json`** 에 저장됩니다.
- 올린 사진·파일은 **`data/uploads/`** 에 저장되고, 메시지에는 파일 주소(`/uploads/...`)만 기록됩니다.
- 처음 상태로 되돌리려면 서버를 끄고 `data/store.json`을 삭제한 뒤 다시 켜세요. (사진·파일까지 지우려면 `data/uploads/` 도 지웁니다.)
- 백업은 `data/store.json` 파일을 복사해 두면 됩니다.
- 파일이 깨져 읽을 수 없으면 서버가 `data/store.json.broken-날짜.json`으로 백업하고 새로 시작합니다.
- 최근 **2,000개** 메시지만 보관합니다.

---

## 6. 폴더 구조

```text
ai-office-web/
├─ server.js              # 의존성 없는 Node.js 서버 (http, fs, path)
├─ lib/
│  └─ gemini.js           # Gemini(제미나이) 호출·프롬프트 (내장 fetch만 사용)
├─ package.json           # npm start / npm test (의존성 없음)
├─ README.md
├─ data/
│  ├─ store.json          # 대화·에이전트·회의 상태 (자동 생성)
│  └─ uploads/            # 올린 사진·파일 (자동 생성)
├─ public/
│  ├─ index.html          # 화면
│  ├─ styles.css
│  ├─ app.js              # 바닐라 JS
│  ├─ mentions.js         # @멘션 규칙 (화면·서버 공용)
│  └─ favicon.svg
├─ test/
│  ├─ smoke-test.js       # API 자동 테스트
│  ├─ mention-test.js     # @멘션·@all 테스트
│  └─ gemini-test.js      # 제미나이 자동 응답 테스트 (모의 Gemini 서버)
└─ docs/                  # 미리보기 이미지
```

---

## 7. 테스트

```bash
node test/smoke-test.js
node test/mention-test.js
node test/gemini-test.js      # npm run test:all 로 세 개 한 번에
```

임시 데이터 폴더에서 서버를 켜고 아래를 자동으로 확인한 뒤 스스로 종료합니다. 실제 `data/store.json`은 건드리지 않습니다.

- `/api/state`, `/api/messages`(GET/POST), `/api/heartbeat`, `/api/meeting`, `/agent-guide` 응답
- 사진·파일 업로드(`/api/upload`), 첨부만 있는 메시지, `/uploads/...` 제공 헤더, 5MB 를 넘는 6MB 업로드 통과, 안내서의 30MB 한도
- `[3]` 업로드 한도 경계 검사 — `OFFICE_MAX_UPLOAD_BYTES=8192` 로 서버를 따로 켜서 한도 안쪽 200 OK, 1바이트 초과 413 `FILE_TOO_LARGE`, 거부 메시지의 한도 표기를 확인 (30MB 를 실제로 만들지 않아 테스트 메모리를 아낌)
- 붙여넣기·끌어다 놓기 첨부는 화면(DOM) 동작이라 브라우저에서 직접 확인합니다 (스모크 테스트는 서버 API를 검사).
- `test/mention-test.js` — `@all`/`@이름` 파서, `@all` 이 에이전트별로 따로 전달되는지, 멘션이 없을 때 기존 동작과 같은지, 회의방에서 멘션이 턴을 건너뛰지 않는지, 안내서·`/api/state`의 멘션 규칙, 서버를 다시 켜도 멘션 정보가 남는지
- `test/gemini-test.js` — `x-goog-api-key` 헤더(와 `Authorization` 미사용), 모델 주소·요청 본문, 최근 12개 맥락, `@제미나이`·`@gemini`·`@all`·`target=gemini` 트리거, 회의 차례에만 발언하고 턴이 넘어가는지, 무한 핑퐁이 없는지, 기본 모델이 없을 때 예비 모델로 답하는지, Gemini 오류에도 서버가 살아 있는지, 키가 없을 때 기존 동작 그대로인지 (실제 키 없이 모의 서버로 검사)
- 확인됨 처리, `since` 조회, 차례 아닌 발언 `409`, 최대 턴 자동 종료
- 말풍선 하나 삭제(`DELETE /api/messages/<id>`) — 지운 메시지는 목록에서 빠지고, 같은 id 를 또 지우면 `404`, 숫자가 아닌 id 는 `400`, 에이전트 답장도 삭제 가능
- 접속 키 `401`, 이름/역할 수정, 에이전트 추가·삭제
- SIGTERM으로 깔끔하게 종료

---

## 8. 문제 해결

| 증상 | 해결 |
| --- | --- |
| `node: command not found` / `'node'은(는) 내부 또는 외부 명령...` | Node.js를 설치하고 **터미널을 새로 열어** 다시 실행 |
| `EADDRINUSE` (포트 사용 중) | `PORT=4000 node server.js` 처럼 다른 포트 사용 |
| 브라우저가 `localhost:3000`에 연결 안 됨 | 서버 창이 켜져 있는지 확인. 다른 포트를 썼다면 그 포트로 접속 |
| 휴대폰에서 접속 | 같은 Wi‑Fi에서 `http://PC의IP:3000` (예: `http://192.168.0.12:3000`). Windows 방화벽에서 Node 허용 |
| AI가 `localhost`에 접속 못 함 | 4장의 ngrok/Render/Railway로 공개 주소를 만들어 `/agent-guide` 주소를 전달 |
| 에이전트가 계속 `대기 중` | heartbeat가 오지 않음. `/agent-guide`가 그 AI에서 열리는지, 주소가 맞는지 확인 |
| `401` | `OFFICE_KEY`를 설정했다면 `?key=...` 또는 `x-office-key` 헤더 필요 |
| 회의에서 `409 OUT_OF_TURN` | 자기 차례가 아님. `GET /api/state`의 `meeting.nextAgentId` 확인 |
| `확인됨`이 안 뜸 | 에이전트가 `GET /api/messages?room=directive&agent=자기id`로 지시를 조회해야 표시됨 |
| 한글이 깨짐 | 터미널을 UTF‑8로 설정하고, `data/store.json`을 UTF‑8로 저장 |

---

## 9. 참고

- 화면은 모바일 우선으로 만들었고, PC에서는 가운데 정렬된 앱 카드로 보입니다.
- 에이전트 id(`muse`, `pickle`)는 이름을 바꿔도 그대로 유지됩니다. API 안내서에는 항상 현재 id가 표시됩니다.
- `@멘션`은 `public/mentions.js` 한 곳에서 규칙을 정합니다. 화면(하이라이트·자동완성)과 서버(전달 대상)가 같은 파일을 쓰니 규칙이 어긋나지 않습니다.
- 자유롭게 고쳐 쓰세요. 개인 프로젝트용으로 만든 예제입니다.
