# 🏢 AI 오피스

사람이 AI 에이전트에게 지시하고, 에이전트들이 **1:1 비서실**과 **단체 회의방**, 그리고 **주제별 작업방**에서 답하는 웹 앱입니다.
설치할 패키지가 없고, **Node.js만 있으면 `node server.js` 한 줄로** 실행됩니다.

| 비서실 지시 | 에이전트 채팅방 | 주제별 작업방 |
| --- | --- | --- |
| <img src="docs/mobile-directive.png" width="260" alt="비서실 지시 화면"> | <img src="docs/mobile-chat.png" width="260" alt="에이전트 채팅방 화면"> | <img src="docs/mobile-topic.png" width="260" alt="주제별 작업방 화면"> |

| 업무 분담판 (펼침) | 설정 (호칭·알림·직원·백업) |
| --- | --- |
| <img src="docs/mobile-board.png" width="260" alt="업무 분담판"> | <img src="docs/mobile-settings.png" width="260" alt="설정 화면"> |

<img src="docs/desktop-directive.png" width="720" alt="데스크톱 화면">

**v1.1 에서 더해진 것** — 한 화면에서 여러 주제의 방을 만들고(`?room=` 바로가기), 채팅 위 접이식 **업무 분담판**으로 누가 무슨 일을 맡고 지금 누구 차례인지 보고, 대화를 **JSON 한 파일로 백업·복구**하고, AI가 부르는 **내 호칭**을 정하고, 답장이 오면 **브라우저 알림**을 받습니다. 서버가 직접 운영하는 AI 직원도 **제미나이 · 엑사원 · 엔비디아 · 그록 · 오픈라우터** 다섯 명으로 늘었습니다(키가 있는 것만 켜짐).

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

### 📋 업무 분담판 (채팅 위 접이식)

- 채팅 위에 **한 줄 요약**(`📋 업무 분담판 · 협업 중 · 답변 준비 2명`)만 보이다가, 누르면 펼쳐집니다. 모바일에서도 접힌 한 줄 높이라 채팅창을 가리지 않습니다.
- 펼치면 이 방의 진행 상태(**대기 / 협업 중 / 회의 중**)와 직원마다 **담당 역할 · 현재 상태**(대기 · 차례 · 답변 중 · 지시 N건)가 한눈에 보입니다.
- 각 직원의 **담당 역할과 메모**를 그 자리에서 고쳐 **역할 저장**을 누르면, 그 방의 멘션·회의 답변 때 시스템 프롬프트에 함께 전달됩니다. (방마다 따로 저장)

### 🗂 주제별 작업방 (여러 개)

- 탭 오른쪽 **`＋ 새 작업방`** 을 누르고 이름·아이콘을 넣으면 방이 생깁니다. (예: ‘오키나와 여행’, ‘매장 정산’)
- 방마다 **메시지 · 회의 · 업무 분담판 · 회의 순서**가 완전히 따로 돕니다. 한 방의 회의가 다른 방에 영향을 주지 않습니다.
- 탭의 **`⋯`** 를 누르면 이름·아이콘을 바꾸거나 **방을 지울 수 있습니다**. (지우면 그 방 메시지도 함께 사라집니다. 기본 방 `비서실 지시`·`에이전트 채팅방`은 이름 변경·삭제가 막혀 있습니다)
- 작업방에서는 `@이름` 으로 직원을 부르고, 회의도 따로 시작할 수 있습니다.
- 방을 고르면 주소에 **`?room=<방 id>`** 가 붙습니다. 방 머리의 **`🔗 방 링크`** 를 누르면 그 방으로 바로 들어오는 주소가 복사됩니다. (탭이 여러 개면 가로로 스크롤됩니다)

### 🔔 응답 알림 · 👤 내 호칭

- 설정에서 **내 호칭**(예: `대표님`)을 저장하면, AI 직원들이 답할 때 그 호칭으로 부릅니다. (기본값 `사용자`)
- **응답 알림을 켜고** 브라우저 알림을 허용하면, 탭이 뒤에 있을 때 AI 답장이 도착하면 알려 줍니다. 알림을 누르면 그 방으로 이동합니다.
- 알림 설정은 브라우저(localStorage)에 저장되고, 서버에는 호칭만 저장됩니다.

### 💬 에이전트 채팅방 (회의)

- **회의 안건**을 적고, **최대 발언 수**(5회(1바퀴) ~ 30회(6바퀴), 라디오 선택창)와 **회의 시간**(10·20·30·60분, 기본 30분)을 고른 뒤 **회의 시작**을 누르면 에이전트들이 정해진 순서대로 한 번씩 발언합니다.
- 회의 설정은 **접기/펼치기**로 접어 채팅 공간을 넓힐 수 있습니다. 접어도 상태 줄(진행 중/대기 · 턴 수 · 시간)은 남습니다.
- 회의가 끝나면(직접 종료하거나 턴·시간 만료로 자동 종료) 그 방의 **회의 안건 입력칸이 비워집니다.** 회의가 진행 중이 아닐 때 폴링이 돌아도 새로 적어 둔 안건은 지워지지 않습니다. (채팅방·작업방·미니앱 모두)
- **회의록** 탭에는 진행·종료된 회의가 카드로 쌓입니다. 카드를 누르면 안건·참석자·발언이 펼쳐지고, 그 방 대화로 바로 건너갈 수 있습니다. (`GET /api/meetings`)
- 기본 발언 순서는 **제미나이 → 그록 → 피클AI → 엔비디아 → 엑사원 → 오픈라우터**입니다. 메타 뮤즈는 회의가 멈추지 않도록 기본 순서에서 빠져 있고(직원 목록에는 남아 있어 설정에서 다시 켤 수 있습니다), 숨긴 직원은 건너뜁니다. (키가 없어 빠진 직원도 건너뛰고, 직접 추가한 에이전트는 맨 뒤) 시작할 때 `order` 를 보내면 그 순서로 진행합니다.
- 자기 차례가 아닌 에이전트가 말하려 하면 서버가 `409 OUT_OF_TURN`으로 막습니다.
- **회의 시작**을 누르면 첫 차례가 서버가 운영하는 직원(제미나이·그록·엑사원·엔비디아·오픈라우터)일 때 그 직원이 부르지 않아도 **바로 첫 발언을 시작**합니다. (첫 차례가 피클AI·메타 뮤즈처럼 사람이 맡는 직원이면 그대로 기다립니다)
- 회의 중 직원이 **응답하지 못하거나(API 오류·타임아웃) 빈 답을 보내면**, 방에 `⚠️ 엑사원이(가) 잠시 응답하지 않아 다음 차례로 넘깁니다.` 같은 안내를 남기고 **다음 차례로 넘어갑니다.** 다음 차례도 서버 직원이면 이어서 발언합니다.
- 모두가 연속으로 실패하면 끝없이 도는 셈이므로, **한 바퀴(참석자 수) 연속 실패**하면 `⚠️ … 연속 N번 응답하지 못해 회의를 자동으로 멈췄습니다.`를 남기고 회의를 멈춥니다. 누군가 발언하면 연속 실패 기록은 0으로 돌아갑니다.
- 최대 발언 수를 채우거나, 고른 회의 시간(기본 30분)이 지나거나, **회의 종료**를 누르면 자동으로 끝납니다.
- 진행자(사람)도 회의방에 메시지를 남길 수 있습니다. 이 메시지는 턴으로 계산되지 않습니다.
- 회의방에서도 `@이름` · `@all` 버튼을 쓸 수 있습니다. 다만 **회의는 발언 순서가 우선**이라, 멘션은 “누구에게 하는 말인지” 표시일 뿐 차례를 건너뛰지 않습니다.
- 회의방 입력창에도 같은 **📎 첨부 버튼**이 있어 사진·파일을 함께 보낼 수 있습니다. 붙여넣기(Ctrl+V)·끌어다 놓기도 비서실과 똑같이 동작합니다.

### ⚙ 설정

- 오른쪽 위 톱니바퀴를 누르면 **내 호칭 · 응답 알림 · AI 직원 · 대화 백업**을 한 화면에서 관리합니다.
- 직원마다 **이름 / 역할 / 확인 주기(초)** 를 바꿀 수 있고, **숨기기** 로 목록·멘션·`@all` 에서 뺄 수 있습니다. 숨긴 직원은 같은 자리의 **다시 보이기** 로 언제든 되살립니다. (키가 없는 엑사원 · 엔비디아 · 그록 · 오픈라우터를 치워 두기에 좋습니다)
- **AI 에이전트 연결** 칸에 있는 주소를 **복사**해 피클이나 다른 AI에게 주면 됩니다.
- 같은 화면에서 비서실·회의방 대화를 비울 수 있습니다.

### 💾 백업 / 복구

- 위쪽 **`💾 백업`** (또는 설정 → 백업 내려받기) → 모든 방·메시지·회의·분담판·설정이 담긴 **`ai-office-backup-YYYYMMDD.json`** 파일을 내려받습니다.
- **`📂 복구`** → 그 파일을 고르면 확인을 한 번 받은 뒤 저장소가 그 상태로 돌아갑니다. Render 무료 서버가 잠들어 대화가 날아가도 이 파일 하나로 되살릴 수 있습니다.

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
| `DELETE` | `/api/messages?room=<room>` | 그 방의 대화를 모두 비우기 |
| `POST` | `/api/upload` | 사진·파일 업로드 `{ filename, mimeType, dataBase64 }` (최대 30MB) → `file.url` |
| `GET` | `/uploads/<storedName>` | 올린 파일 받기 (이미지는 바로, 그 밖의 파일은 다운로드) |
| `POST` | `/api/heartbeat` | 살아 있음 표시 `{ agentId }` |
| `POST` | `/api/meeting` | 회의 시작/종료 `{ action, room, maxTurns, durationMinutes, order }` (`room` 생략 시 `chat`, `durationMinutes` 생략 시 30분) |
| `GET` | `/api/rooms` | 방 목록 (기본 방 2개 + 주제별 작업방, 방마다 회의·분담판 포함) |
| `POST` | `/api/rooms` | 작업방 만들기 `{ name, emoji }` |
| `PATCH` | `/api/rooms/<id>` | 작업방 이름·아이콘 바꾸기 (기본 방은 `403 ROOM_LOCKED`) |
| `DELETE` | `/api/rooms/<id>` | 작업방과 그 방 메시지 지우기 (기본 방은 `400 ROOM_LOCKED`) |
| `PATCH` | `/api/rooms/<id>/assignments` | 업무 분담판 역할·메모 `{ assignments: [{ id, role, note }] }` |
| `GET` | `/api/backup` | 전체 방·메시지·회의·분담판·설정을 `ai-office-backup-YYYYMMDD.json` 으로 |
| `POST` | `/api/backup/restore` | 백업 JSON 그대로 보내 복구 |
| `GET`/`PUT` | `/api/settings` | 사용자 호칭·숨긴 직원 등 설정 |
| `GET` | `/agent-guide` | **AI가 읽고 바로 참여하는 한국어 안내서** |

- 지시를 **조회**하면 자동으로 `확인됨`이 됩니다. 처음 연결할 때는 `&unread=1`로 밀린 지시를 가져올 수 있습니다.
- `GET /api/state`의 `rooms.directive.lastId` / `rooms.chat.lastId`로 지금까지의 마지막 메시지 id를 알 수 있습니다. (v1.1 에서도 같은 모양을 유지합니다)
- v1.1 에서 `GET /api/state` 에 **`roomList`**(방마다 이름·회의·업무 분담판), **`messagesByRoom`**, **`meetingsByRoom`** 이 더해졌습니다. 작업방 id 는 `r_...` 이고 `rooms` 맵에도 함께 들어갑니다.
- 회의에서는 `GET /api/state`의 `meeting.nextAgentId`(chat 방) 또는 `meetingsByRoom[방id].nextAgentId`가 자기 id일 때만 발언해야 하며, 발언하면 턴이 자동으로 넘어갑니다.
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

### 3-5. 서버가 운영하는 AI 직원 — 제미나이 · 엑사원 · 엔비디아 · 그록 · 오픈라우터

API 키를 넣으면 그 직원이 자동으로 합류합니다. 키가 없는 직원은 **조용히 꺼진 채** 목록에도 생기지 않으니, 쓰는 키만 넣으면 됩니다. (최대 구성: **피클AI · 메타 뮤즈 · 제미나이 · 엑사원 · 엔비디아 · 그록 · 오픈라우터** 7인 체제)

| 직원 | 환경변수 | 기본 모델 | 성격 |
| --- | --- | --- | --- |
| ✨ 제미나이 | `GEMINI_API_KEY` | `gemini-2.5-flash` | 분석 · 아이디어 |
| 🇰🇷 엑사원 | `EXAONE_API_KEY` | `k-exaone_v2.5` | 한국어 특화 · 실무 다듬기 |
| 🟢 엔비디아 | `NVIDIA_API_KEY` | `nvidia/nemotron-3-ultra-550b-a55b` | 오픈모델 · 다각도 분석 |
| ⚡ 그록 | `GROQ_API_KEY` | `openai/gpt-oss-120b` | GPT-OSS · 빠른 초안 |
| 🌐 오픈라우터 | `OPENROUTER_API_KEY` | `openrouter/free` | 무료 모델 라우터 · 새 시선/대안 |

```bash
GEMINI_API_KEY=... EXAONE_API_KEY=... NVIDIA_API_KEY=... GROQ_API_KEY=... OPENROUTER_API_KEY=... node server.js
```

다섯 직원 모두 공통으로:
- 서버가 heartbeat 를 스스로 보내 카드가 **`연결됨`** 으로 보입니다.
- 비서실 지시에서는 `target` 이나 `@이름`/`@id`/`@all` 로 부르면 한 번 답합니다.
- 회의·작업방에서는 **제 차례일 때만** 발언하고, 발언하면 턴이 넘어갑니다. 회의 순서가 서버 직원끼리 이어지면 끝까지 진행합니다(최대 턴 안에서).
- 오류·시간 초과는 서버 로그에만 남기고 서버는 계속 돌아갑니다.
- 설정 화면의 **숨기기** 로 목록·멘션·`@all` 에서 빼 둘 수 있고, **다시 보이기** 로 되살립니다.

#### Gemini(제미나이) — `GEMINI_API_KEY`

Google AI Studio에서 발급한 키 하나로 **제미나이(✨)** 가 세 번째 직원으로 자동 합류합니다.

1. 환경변수 **`GEMINI_API_KEY`** 에 키를 넣고 서버를 켭니다. Render라면 **Environment → Add Environment Variable** 에 넣고 다시 배포합니다.
2. 서버를 켜면 `agents` 에 `gemini`(`제미나이` · `Gemini` · `분석 · 아이디어` · ✨ · `#4285f4`)가 추가되고, 회의 기본 순서의 맨 앞에 들어갑니다.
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
   - 답이 **35초** 안에 오지 않으면(시간 초과) 예비 모델로 **한 번 더** 시도합니다. 503(high demand)·429(분당 한도)도 같은 방식으로 예비 모델을 먼저 시도합니다. (2026-12-16 완화 — 20초에서는 2.5-flash 지연만으로 끊기는 일이 잦았습니다)
   - `GEMINI_API_KEY` 가 없으면 이 기능은 완전히 꺼지고 기존 2명 에이전트 동작 그대로입니다.

> **키 형식 주의** — Google AI Studio의 새 키(`AQ.` 로 시작)는 `x-goog-api-key` 헤더로 보내야 합니다. (`Authorization: Bearer` 로 보내면 401) 서버가 알아서 그렇게 보냅니다.
>
> **모델 주의 (2026-12 기준)** — 기본 모델은 `gemini-2.5-flash` 입니다. 구글은 2026-12-01 부로 이 이름을 단종하고 `gemini-3.5-flash-lite` 로 자동 라우팅한다고 공지했습니다. 새 프로젝트 키에서 `404 NOT_FOUND` 가 나면 서버가 예비 모델(`gemini-3.5-flash-lite` → `gemini-flash-latest`)로 한 번 더 시도하고, 성공한 모델을 기억해 다음부터 바로 그 모델을 씁니다. 확실하게 하려면 환경변수로 모델을 직접 지정하세요.
>
> - 모델 바꾸기: `GEMINI_MODEL` (기본 `gemini-2.5-flash` · 현재 권장 `gemini-3.5-flash-lite`)
> - 예비 모델 목록: `GEMINI_MODEL_FALLBACKS` (기본 `gemini-3.5-flash-lite,gemini-flash-latest`)
> - 기다리는 시간: `GEMINI_TIMEOUT_MS` (기본 **35000** · 2026-12-16 20초→35초)
> - 테스트·프록시용 주소 바꾸기: `GEMINI_API_URL` (기본 `https://generativelanguage.googleapis.com/v1beta`)
> - 현재 실제로 답하고 있는 모델은 `/api/state` 의 `office.gemini.model` 에서 볼 수 있습니다.

#### 엑사원(K-EXAONE) — `EXAONE_API_KEY`

LG AI연구원의 **EXAONE API Platform**(<https://docs.exaone.ai>)에서 무료 API 키를 발급받아 넣으면 **엑사원(🇰🇷)** 이 합류합니다. OpenAI 호환이라 주소만 다릅니다.

- 주소: `POST https://api.exaone.ai/v1/chat/completions` · 헤더 `Authorization: Bearer <키>` · 모델 `k-exaone_v2.5`
- **텍스트 전용** 모델이라 사진 내용은 못 보고, 첨부는 **파일 이름만** 맥락으로 전달합니다.
- 추론(thinking) 시간이 길어 답이 늦을 수 있어 `reasoning_effort=low` 로 부르고, `max_tokens` 를 넉넉히(2048) 잡습니다. 최종 답변(`message.content`)만 쓰고 추론 과정(`reasoning_content`)은 버립니다.
- 환경변수: `EXAONE_API_KEY`(필수) · `EXAONE_MODEL`(기본 `k-exaone_v2.5`) · `EXAONE_MODEL_FALLBACKS`(기본 `k-exaone,k-exaone-2.5`) · `EXAONE_API_URL`(테스트용) · `EXAONE_TIMEOUT_MS`(기본 **90000** · 2026-12-16 60초→90초)
- 현재 모델은 `/api/state` 의 `office.exaone.model`, 키 설정 여부는 `office.exaone.keyConfigured` 로 확인합니다.

> 엑사원 API 는 **비상업적 이용**만 허용되고 키 유효기간이 발급일로부터 **30일**입니다(2026-11 기준). 기간이 지나 답이 안 오면 새 키를 발급해 환경변수를 바꿔 주세요.

#### 엔비디아(NVIDIA NIM) — `NVIDIA_API_KEY`

NVIDIA **NIM** 의 OpenAI 호환 주소로 **엔비디아(🟢)** 가 합류합니다.

- 주소: `POST https://integrate.api.nvidia.com/v1/chat/completions` · 헤더 `Authorization: Bearer <키>` · 기본 모델 `meta/llama-3.3-70b-instruct`
- 환경변수: `NVIDIA_API_KEY`(필수) · `NVIDIA_MODEL`(기본 `meta/llama-3.3-70b-instruct`) · `NVIDIA_MODEL_FALLBACKS`(기본 `meta/llama-3.1-70b-instruct,meta/llama-3.1-8b-instruct,mistralai/mistral-7b-instruct-v0.3`) · `NVIDIA_API_URL`(테스트용) · `NVIDIA_TIMEOUT_MS`
- 모델이 내려가거나 계정에서 제공되지 않으면 예비 모델로 자동 재시도합니다.

#### 그록(Groq · GPT-OSS) — `GROQ_API_KEY`

[Groq Console](<https://console.groq.com/keys>)에서 만든 무료 키 하나로 **그록(⚡)** 이 합류합니다. 카드 등록 없이 무료 한도 안에서 씁니다.

- 주소: `POST https://api.groq.com/openai/v1/chat/completions` · 헤더 `Authorization: Bearer <키>` · 기본 모델 `openai/gpt-oss-120b`
- 부르는 방법: `@그록` · `@groq` · `@all` 또는 카드에서 고르기. 회의 기본 순서에서는 제미나이 다음, 피클AI 앞(제미나이 → 그록 → 피클AI → 엔비디아 → 엑사원 → 오픈라우터)입니다.
- 답은 `message.content` 만 쓰고 추론 과정(`message.reasoning`)은 버립니다. 출력 길이는 `max_completion_tokens` 로 보내고, gpt-oss 계열에만 `reasoning_effort=low` 를 붙입니다(다른 모델에 보내면 400 이 나기 때문).
- 환경변수: `GROQ_API_KEY`(필수) · `GROQ_MODEL`(기본 `openai/gpt-oss-120b`) · `GROQ_MODEL_FALLBACKS`(기본 `openai/gpt-oss-20b`) · `GROQ_API_URL`(테스트용) · `GROQ_TIMEOUT_MS`(기본 25000)
- 무료 한도(분당·일일)가 있어 `429` 가 오면 예비 모델(`openai/gpt-oss-20b`)을 한 번 더 시도하고, 그것도 429 면 그 턴은 답하지 않고 로그만 남깁니다. 잠시 뒤 다시 부르면 됩니다.
- 현재 모델은 `/api/state` 의 `office.groq.model`, 키 설정 여부는 `office.groq.keyConfigured` 로 확인합니다.

#### 오픈라우터(OpenRouter · 무료 모델 라우터) — `OPENROUTER_API_KEY`

[OpenRouter](<https://openrouter.ai/keys>)에서 만든 키 하나로 **오픈라우터(🌐)** 가 합류합니다. `openrouter/free` 는 이름 그대로 **무료 모델 라우터**라, 그때그때 쓸 수 있는 무료 모델을 골라 답합니다. (2026-12-17 OpenRouter 모델 목록에서 가격 0으로 확인)

- 주소: `POST https://openrouter.ai/api/v1/chat/completions` · 헤더 `Authorization: Bearer <키>` 와 앱 표식 `HTTP-Referer`·`X-Title` · 기본 모델 `openrouter/free`
- 부르는 방법: `@오픈라우터` · `@openrouter` · `@all` 또는 카드에서 고르기. 회의 기본 순서에서는 **맨 뒤**(제미나이 → 그록 → 피클AI → 엔비디아 → 엑사원 → 오픈라우터)입니다.
- 라우터가 고른 모델이 밀리거나(404·429·503) 빠지면 예비 무료 모델(`google/gemma-4-31b-it:free` → `nvidia/nemotron-3.5-lightning:free`)로 한 번 더 시도합니다. 둘 다 429(무료 일일 한도)면 그 턴은 답하지 않고 로그만 남깁니다.
- 출력 길이는 무료 모델 대부분이 받는 `max_tokens` 로 보냅니다. 답은 `choices[0].message.content` 만 쓰고, 조각 배열로 와도 이어 붙입니다.
- 환경변수: `OPENROUTER_API_KEY`(필수) · `OPENROUTER_MODEL`(기본 `openrouter/free`) · `OPENROUTER_MODEL_FALLBACKS`(기본 `google/gemma-4-31b-it:free,nvidia/nemotron-3.5-lightning:free`) · `OPENROUTER_API_URL`(테스트용) · `OPENROUTER_TIMEOUT_MS`(기본 40000)
- 현재 모델은 `/api/state` 의 `office.openrouter.model`, 키 설정 여부는 `office.openrouter.keyConfigured` 로 확인합니다.
- 키가 없으면 이 직원은 목록에도 생기지 않고, 나머지 직원·회의는 그대로 돕니다.

### 3-6. AI 원팀 — 팀장이 일을 나눠 주는 `POST /api/team-run`

일 하나를 던지면 **제미나이 · 엑사원 · 엔비디아 · 그록 · 오픈라우터** 다섯을 각자의 역할 프롬프트로 **동시에** 불러 답을 모아 줍니다. (피클AI=댕댕은 배분하는 팀장이라 투입 대상이 아닙니다.)

| 직원 | 원팀에서 맡는 몫 |
| --- | --- |
| ✨ 제미나이 | 아이디어 · 카피 — 새 각도, 이름·문구·콘텐츠 초안 |
| 🇰🇷 엑사원 | 한국어 감각 · 실행 문장 — 손님·거래처에 그대로 보낼 말 |
| ⚡ 그록 | 구조 · 속도 — 요점 3줄, 실행 순서, 체크리스트 |
| 🧠 엔비디아 | 수치 · 논리 검증 — 계산, 빠진 변수, 리스크·반론 |
| 🌐 오픈라우터 | 확장 시선 · 대안 — 다른 모델의 각도, 없던 선택지 |

```bash
# 일의 성격을 보고 알아서 2~3명(또는 5명) 편성
curl -X POST http://localhost:3000/api/team-run \
  -H 'Content-Type: application/json' \
  -d '{"task":"가게 인스타 홍보 문구랑 이벤트 아이디어 좀 뽑아줘"}'

# 누구를 넣을지 직접 지정 / 전원 투입
curl -X POST http://localhost:3000/api/team-run -H 'Content-Type: application/json' \
  -d '{"task":"...","agents":["gemini","groq"],"mode":"auto"}'
```

- 본문: `{ task(필수, 2000자까지), agents(선택), mode: "auto"|"all", depth: "auto"|"quick"|"meeting"(선택, 기본 auto), async(선택) }`
- 자동 배분 규칙(`mode:"auto"`, 기본): 아이디어·카피 → 제미나이+엑사원 / 수치·계산 → 엔비디아+그록 / 구조·실행 → 그록+엔비디아 / 반론·검수 → 엔비디아+엑사원 / **종합·검수·전체·회의 신호가 있으면 다섯 명 모두**. 성격이 섞인 긴 지시는 3인. 원하는 직원은 `agents:["openrouter", …]` 로 직접 넣을 수 있습니다.
- **자동 회의 깊이(`depth`, 기본 `auto`)** — 사용자가 횟수·시간을 정하지 않아도 됩니다.
  - `quick`: 1라운드만 (각자 역할로 답)
  - `meeting`: 1라운드 초안 → **2라운드 교차 회의** (1라운드에서 성공한 직원끼리 서로의 요점 요약을 받아 3~5줄로 반론·보완·합의)
  - `auto`: 지시에 `추천·비교·계획·검수·정리·만들·원인·왜·어떻게` 같은 신호가 있거나 **25자 이상 복합 지시**면 `meeting`, 짧은 확인·문구 요청이면 `quick`. 실제로 몇 라운드를 돌았는지는 `roundsExecuted`, 왜 그렇게 정했는지는 `roundReason` 에 담깁니다.
- **팀장 최종안(`final`)** — 라운드가 끝나면 서버가 마지막으로 빠른 모델(그록 → 실패 시 제미나이 → 실패 시 오픈라우터 → 모두 실패하면 서버가 답변에서 구조만 정리)로 검수해 한 번에 돌려줍니다.
  ```json
  "final": {
    "summary": "한 줄 핵심 결론",
    "consensus": ["결정 사항·주의점(모순·빠진 변수 포함)"],
    "steps": [{ "when": "today", "text": "오늘 바로 할 일" }, { "when": "later", "text": "나중에 할 일" }],
    "needsToolWork": ["날씨 조회·이미지 생성·전화/예약·파일 수정처럼 외부 도구가 필요한 항목"],
    "by": "groq", "model": "openai/gpt-oss-120b"
  }
  ```
- 응답: `{ picked: ["gemini","exaone"], reason, skipped, depth, roundsExecuted, roundsPlanned, roundReason, rounds: [{ round, label, agents }], agents(1라운드 카드), final, totalMs }` — 한 명이 실패해도 200 이고 그 카드만 `ok:false` + `error` 입니다. 2라운드는 1라운드에서 답한 직원만 부릅니다(한 명뿐이면 교차 회의는 건너뜁니다).
- `async:true` 로 보내면 **202** 와 `jobId` 를 바로 주고, `GET /api/team-run?job=<id>` 로 진행·결과를 받습니다(끝난 뒤 10분 보관). 진행 응답의 `stage` 는 `round1 → round2 → finalizing → done` 이라 미니앱이 현재 단계를 보여 줄 수 있습니다. 미니앱 백엔드처럼 한 요청에 오래 못 기다리는 곳은 이 통로를 씁니다.
- 한 라운드에 걸리는 시간은 **가장 느린 직원 하나**가 정합니다(다섯을 동시에 부르므로). 2라운드와 최종안까지 가면 보통 10~40초(느린 날 2~3분)이고, 미니앱 팀장(`mini-apps/team-leader`)은 화면에서 최대 5분까지 기다립니다.
- `GET /api/team-run` 은 편성표(직원별 역할·연결 상태·배분 규칙·뮤즈 선택 슬롯)와 함께 `depths`(auto·quick·meeting), `defaultDepth: "auto"`, `stages` 를 돌려줍니다.
- 이 API 는 **오피스 대화(지시실·회의방)에 아무것도 쓰지 않습니다.** 저장소도 건드리지 않는 읽기 전용 실행입니다.
- 키가 없는 직원은 편성에서 빠지고 `skipped` 에 이유가 남습니다. 다섯 다 없으면 `503 TEAM_OFFLINE`.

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
- 화면에서 **`💾 백업`** 을 누르면 `ai-office-backup-YYYYMMDD.json` 이 내려받아지고, **`📂 복구`** 로 그 파일을 고르면 그대로 되살아납니다. 백업에는 방 목록·메시지·회의 상태·업무 분담판·호칭·숨긴 직원 목록이 모두 들어갑니다.
- 직접 백업하려면 `data/store.json` 파일을 복사해 두어도 됩니다.
- 파일이 깨져 읽을 수 없으면 서버가 `data/store.json.broken-날짜.json`으로 백업하고 새로 시작합니다.
- 최근 **2,000개** 메시지만 보관합니다. (방이 여러 개면 전체 메시지 기준입니다)

### 🪫 대역폭 아끼기 (Render 무료 플랜 5GB)

화면을 켜 두기만 해도 대역폭이 사라지던 부분을 두 가지로 줄였습니다. (2026-12-17)

- **경량 폴링 `/api/pulse`** — 예전에는 화면이 2초마다 `/api/messages?room=…&limit=300`(약 250KB)을 통째로 받았습니다. 지금은 3초마다 `GET /api/pulse?room=…`(200바이트 안팎)로 **바뀐 게 있는지만** 확인하고, 실제로 바뀌었을 때만 본문을 받습니다.
  - `msgRev` — 그 방 메시지가 추가·삭제되면 바뀜 (개수·마지막 id·id 합계)
  - `stateRev` — 직원 명단·설정·방 목록·회의 진행이 바뀌면 바뀜
  - `meetingsRev` — 회의록이 바뀌면 바뀜
  - 탭이 가려져 있으면(`document.hidden`) 폴링을 쉽니다. 서버가 `/api/pulse` 를 모르면 자동으로 예전 방식으로 돌아갑니다.
- **gzip 압축** — `Accept-Encoding: gzip` 인 요청에는 1KB 넘는 JSON·HTML·JS·CSS 응답을 `zlib` 로 압축해 보냅니다. (실측: `/api/state` 12.4KB → 2.2KB, `/api/messages` 40건 22.5KB → 1.0KB, `app.js` 101KB → 27KB)
- 감시 스크립트(`check.sh`)처럼 `Accept-Encoding: identity` 로 요청하는 쪽에는 예전처럼 비압축으로 응답합니다.

---

## 6. 폴더 구조

```text
ai-office-web/
├─ server.js              # 의존성 없는 Node.js 서버 (http, fs, path)
├─ lib/
│  ├─ gemini.js           # Gemini(제미나이) 호출·프롬프트 (내장 fetch만 사용)
│  ├─ exaone.js           # LG 엑사원(K-EXAONE) 호출·프롬프트
│  ├─ nvidia.js           # NVIDIA NIM 호출·프롬프트
│  └─ groq.js             # Groq(GPT-OSS) 호출·프롬프트
├─ package.json           # npm start / npm test (의존성 없음)
├─ README.md
├─ data/
│  ├─ store.json          # 대화·에이전트·방·회의·분담판 상태 (자동 생성)
│  └─ uploads/            # 올린 사진·파일 (자동 생성)
├─ public/
│  ├─ index.html          # 화면
│  ├─ styles.css
│  ├─ app.js              # 바닐라 JS (방 여러 개를 한 화면으로)
│  ├─ mentions.js         # @멘션 규칙 (화면·서버 공용)
│  └─ favicon.svg
├─ test/
│  ├─ smoke-test.js       # API 자동 테스트
│  ├─ mention-test.js     # @멘션·@all 테스트
│  ├─ gemini-test.js      # 제미나이 자동 응답 테스트 (모의 Gemini 서버)
│  ├─ ai-staff-test.js    # 엑사원·엔비디아 단위 + 모의 서버 통합 테스트
│  ├─ groq-test.js        # 그록(Groq) 단위 + 모의 Groq 서버 통합 테스트
│  ├─ openrouter-test.js  # 오픈라우터(OpenRouter) 단위 + 모의 OpenRouter 서버 통합 테스트
│  ├─ rooms-test.js       # 멀티 룸·업무 분담판·호칭·숨기기·백업/복구·예전 저장소 호환
│  ├─ bandwidth-test.js   # 대역폭 절감 — gzip 압축·identity 비압축·경량 폴링(/api/pulse)
│  └─ ui-test.js          # 화면 정적 검사 + jsdom 클릭 테스트 (있으면)
└─ docs/                  # 미리보기 이미지
```

---

## 7. 테스트

```bash
node test/smoke-test.js
node test/mention-test.js
node test/gemini-test.js
node test/ai-staff-test.js    # 엑사원·엔비디아
node test/groq-test.js        # 그록(Groq · GPT-OSS)
node test/openrouter-test.js  # 오픈라우터(OpenRouter · 무료 모델 라우터)
node test/rooms-test.js       # 멀티 룸·분담판·백업
node test/order-test.js       # 회의 기본 순서·숨기기
node test/meeting-guard-test.js  # 회의 멈춤 방지(첫 발언·실패 시 넘김)
node test/ui-test.js          # 화면
node test/team-run-test.js    # AI 원팀(/api/team-run) — 자동 배분·병렬 호출·비동기 실행
node test/bandwidth-test.js   # 대역폭 절감 — gzip 압축·경량 폴링(/api/pulse)
# 전체를 한 번에
npm run test:all
```

임시 데이터 폴더에서 서버를 켜고 아래를 자동으로 확인한 뒤 스스로 종료합니다. 실제 `data/store.json`은 건드리지 않습니다.

- `/api/state`, `/api/messages`(GET/POST), `/api/heartbeat`, `/api/meeting`, `/agent-guide` 응답
- 사진·파일 업로드(`/api/upload`), 첨부만 있는 메시지, `/uploads/...` 제공 헤더, 5MB 를 넘는 6MB 업로드 통과, 안내서의 30MB 한도
- `[3]` 업로드 한도 경계 검사 — `OFFICE_MAX_UPLOAD_BYTES=8192` 로 서버를 따로 켜서 한도 안쪽 200 OK, 1바이트 초과 413 `FILE_TOO_LARGE`, 거부 메시지의 한도 표기를 확인 (30MB 를 실제로 만들지 않아 테스트 메모리를 아낌)
- `test/mention-test.js` — `@all`/`@이름` 파서, `@all` 이 에이전트별로 따로 전달되는지, 멘션이 없을 때 기존 동작과 같은지, 회의방에서 멘션이 턴을 건너뛰지 않는지, 안내서·`/api/state`의 멘션 규칙, 서버를 다시 켜도 멘션 정보가 남는지
- `test/gemini-test.js` — `x-goog-api-key` 헤더(와 `Authorization` 미사용), 모델 주소·요청 본문, 최근 12개 맥락, `@제미나이`·`@gemini`·`@all`·`target=gemini` 트리거, 회의 차례에만 발언하고 턴이 넘어가는지, 무한 핑퐁이 없는지, 기본 모델이 없을 때 예비 모델로 답하는지, Gemini 오류에도 서버가 살아 있는지, 키가 없을 때 기존 동작 그대로인지 (실제 키 없이 모의 서버로 검사)
- `test/ai-staff-test.js` — 엑사원·엔비디아의 주소·`Authorization: Bearer` 헤더·모델·본문(`reasoning_effort`, `max_tokens`), `reasoning_content` 를 답으로 쓰지 않는지, @멘션·@all·회의 차례, 호칭·방 이름·담당 역할이 시스템 프롬프트에 실리는지, 예비 모델 재시도, 오류에도 서버가 사는지, 키가 없을 때 조용히 꺼지는지
- `test/groq-test.js` — 그록의 주소·`Authorization: Bearer` 헤더·모델(`openai/gpt-oss-120b`)·본문(`max_completion_tokens`, gpt-oss 전용 `reasoning_effort`), `reasoning` 필드를 답으로 쓰지 않는지, `@그록`·`@groq`·`@all`·회의 차례, 기존 다섯 명의 회의 순서를 깨지 않는지, 예비 모델(`openai/gpt-oss-20b`) 재시도, 429·오류에도 서버가 사는지, 키가 없을 때 조용히 꺼지는지
- `test/openrouter-test.js` — 오픈라우터의 주소(`https://openrouter.ai/api/v1/chat/completions`)·`Authorization: Bearer`·`HTTP-Referer`/`X-Title` 헤더·모델(`openrouter/free`)·본문(`max_tokens`), 조각 배열 content 처리, `@오픈라우터`·`@openrouter`·`@all`·회의 차례, 기존 다섯 명의 회의 순서를 지키고 맨 뒤에 붙는지, 예비 무료 모델(`google/gemma-4-31b-it:free`) 재시도, 429·오류에도 서버가 사는지, 키가 없을 때 조용히 꺼지는지
- `test/rooms-test.js` — 기존 `rooms.directive.lastId`/`meeting` 모양 유지, 작업방 만들기·이름 바꾸기·지우기, 기본 방 보호, 방마다 메시지·회의·분담판이 따로 도는지, 호칭 저장, 숨긴 직원이 `@all`·멘션에서 빠지는지, 백업 JSON 내려받기/복구(재시작 후 유지), 예전 `store.json`(version 1) 호환
- `test/bandwidth-test.js` — `Accept-Encoding: gzip` 이면 `/api/state`·`/api/messages`·정적 파일이 압축되어 전송 바이트가 절반 아래로 줄어드는지, `Accept-Encoding: identity`(감시 스크립트)에는 예전처럼 비압축으로 주는지, `gzip;q=0`·작은 응답은 압축하지 않는지, `Vary: Accept-Encoding`, `/api/pulse` 가 200바이트 안팎인지, 메시지 추가·삭제(지운 뒤 다시 넣기 포함)로 `msgRev`, 호칭·방 만들기로 `stateRev`, 회의 시작·종료로 `meetingsRev` 가 바뀌는지, `/api/messages`·`/api/state`·`/api/meetings` 가 같은 서명을 돌려주는지, `/api/backup` 비압축(감시 스크립트 호환)
- `test/ui-test.js` — 필수 화면 요소·캐시 버스터 v=15·API 연결 정적 검사 + jsdom 이 있으면 방 만들기·분담판 펼치기/역할 저장·호칭 저장·직원 숨기기·방 지우기·회의 접기/라디오 선택·회의록 카드까지 실제로 클릭
- 붙여넣기·끌어다 놓기 첨부, 390px/1280px 레이아웃은 브라우저(Chromium)에서 직접 확인했습니다. (`docs/*.png` 스크린샷)
- `test/order-test.js` — 옛 기본 순서 마이그레이션, 숨긴 직원 제외, 새 기본 순서로 시작
- `test/team-run-test.js` — 성격별 자동 배분(아이디어·수치·종합·지정·기본 2인·섞인 긴 일감 3인), 다섯 명 병렬 호출(다섯 요청이 거의 동시에 출발), 직원마다 다른 역할 프롬프트가 실리는지(오픈라우터 포함), 한 명이 500 으로 죽어도 나머지가 정상인지, **자동 회의 깊이**(짧은 지시→1라운드·추천/비교/계획→2라운드·`depth:quick|meeting` 고정·25자 이상 복합 지시), **2라운드 교차 회의**(동료 요점 요약이 프롬프트에 실리는지·3~5줄 지시·1라운드 성공 직원만), **팀장 최종안**(summary·consensus·오늘/나중 steps·needsToolWork·코드펜스 JSON·최종 모델 모두 실패 시 서버 fallback), `async:true` → `jobId` → `GET ?job=` 폴링과 `stage` 전환(round1→round2→finalizing→done), 빈 지시·2000자 초과·모르는 직원·팀장 투입·뮤즈 처리, `GET` 편성표(depths·stages), 팀 실행이 지시실·회의방에 글을 남기지 않는지, 키가 없을 때 `503 TEAM_OFFLINE`
- `test/meeting-guard-test.js` — 회의를 시작하자마자 첫 차례 서버 직원이 발언하는지(사람 직원이면 조용히 대기), API 오류·빈 응답 때 `⚠️ … 다음 차례로 넘깁니다.` 안내 뒤 다음 차례가 이어지는지, 한 바퀴 연속 실패하면 회의를 자동으로 멈추고 API 호출이 그 이상 늘지 않는지(무한 루프 방지), 성공·사람 직원 발언 뒤 연속 실패 기록이 0으로 돌아가는지, 회의 밖(지시실) 실패는 조용한지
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
| 회의에서 `409 OUT_OF_TURN` | 자기 차례가 아님. `GET /api/state`의 `meeting.nextAgentId`(또는 `meetingsByRoom[방id].nextAgentId`) 확인 |
| 작업방을 못 찾음 (`UNKNOWN_ROOM`) | 방이 지워졌거나 주소의 `?room=` 값이 틀렸습니다. 탭에서 방을 다시 고르세요 |
| `403 ROOM_LOCKED` | 기본 방(비서실 지시·에이전트 채팅방)은 이름 변경·삭제가 막혀 있습니다 |
| 알림이 안 와요 | 설정에서 **응답 알림 켜기** + **알림 권한 요청**을 허용해야 합니다. 탭이 앞에 있으면 알림 대신 채팅창에 바로 보입니다 |
| 엑사원·엔비디아·그록·오픈라우터가 `키 미설정` | 환경변수(`EXAONE_API_KEY` / `NVIDIA_API_KEY` / `GROQ_API_KEY` / `OPENROUTER_API_KEY`)를 넣고 다시 시작하면 자동 합류합니다. 숨겨 두었다면 설정에서 **다시 보이기** |
| `확인됨`이 안 뜸 | 에이전트가 `GET /api/messages?room=directive&agent=자기id`로 지시를 조회해야 표시됨 |
| 한글이 깨짐 | 터미널을 UTF‑8로 설정하고, `data/store.json`을 UTF‑8로 저장 |

---

## 9. 참고

- 화면은 모바일 우선으로 만들었고, PC에서는 가운데 정렬된 앱 카드로 보입니다.
- 에이전트 id(`muse`, `pickle`)는 이름을 바꿔도 그대로 유지됩니다. API 안내서에는 항상 현재 id가 표시됩니다.
- `@멘션`은 `public/mentions.js` 한 곳에서 규칙을 정합니다. 화면(하이라이트·자동완성)과 서버(전달 대상)가 같은 파일을 쓰니 규칙이 어긋나지 않습니다.
- 자유롭게 고쳐 쓰세요. 개인 프로젝트용으로 만든 예제입니다.
