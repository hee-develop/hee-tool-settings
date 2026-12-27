# context-board

여러 AI 코딩 세션(Claude Code, Codex, Antigravity CLI `agy`)을 동시에 돌릴 때 맥락을 잃지 않도록, 에이전트의 턴이 끝날 때마다 세션을 LLM으로 요약해 파일로 저장하고, 보드 화면에서 "내 차례"인 세션, 지금 진행 중인 세션, 그 밖에 Herdr 탭이 열려 있는 세션을 요약과 함께 보여 주는 mod입니다.

## 무엇을 하나

- 하나의 mod가 props로 역할을 나눕니다.
  - worker(`props { worker: true }`): 레이아웃의 0px 블록(`context-worker`)으로 살아 있으면서 화면에는 아무것도 그리지 않습니다. 에이전트가 `working`에서 다른 상태로 바뀌면(턴 종료) 그 세션을 요약해 저장합니다.
  - board(그 외): 명령 팔레트의 `맥락 보드` 또는 `mod.open` 으로 여는 팝업(폭 720px, 높이 70%)입니다.
  - panel(`props { bare: true, panel: true }`): 우측 패널(Files, Changes, Git, Sessions 옆)의 `Context` 탭입니다. 보드와 같은 내용을 좁은 폭에 맞춰 보여 줍니다. 머리줄은 높이 32px에 왼쪽 `Context`, 오른쪽 자동 요약 토글과 새로고침입니다. `내 차례`·`진행 중` 행의 space 이름은 둘째 줄로 내려갑니다. 키보드를 가져가지 않고 Esc 처리도 없으며, 행을 눌러도 패널을 닫지 않고 이동만 합니다.
- 보드 화면(위에서 아래, 전체가 세로 스크롤)
  - 머리줄(높이 36px): 왼쪽에 `맥락 보드`, 오른쪽에 자동 요약 토글(`자동 요약 켜짐`/`꺼짐`)과 새로고침 버튼.
  - `내 차례`: 상태가 `blocked`(입력 필요) 또는 `done`(끝났는데 아직 안 본 것)인 에이전트를 오래 기다린 순서로 보여 줍니다. 행에는 도구 아이콘, 제목, space 이름, 기다린 시간(`<1m`, `42m`, `5h`, `3d`), 상태색 점이 있고 둘째 줄에 요약의 `질문`(없으면 `다음`)이 나옵니다. 요약이 아직 없는 세션에는 `요약` 버튼이 붙어 지금 바로 요약을 요청할 수 있습니다.
  - `진행 중`: 상태가 `working`인 에이전트를 오래 진행한 순서(진행 시간이 긴 순, 알 수 없으면 맨 뒤)로 보여 줍니다. 요약이 없어도 행이 나옵니다. 행에는 도구 아이콘(도구를 모르면 빈 자리), 제목, space 이름, 진행 시간, 진행 중 색 점이 있습니다. 점은 천천히 깜빡이며(타이머 없이 네이티브 애니메이션) 진행 중임을 보여 줍니다. 진행 시간은 15초마다 갱신됩니다. 그 아래에는 작은 `지난 턴 요약` 라벨과 함께 `목표`/`한 일`/`다음`/`질문`(빈 값은 생략)이 나오며, 요약이 없으면 라벨도 없습니다. 이 요약은 이전 턴이 끝났을 때 만든 것이라 지금 하는 일과 다를 수 있습니다. 요약이 아직 없는 세션에는 `내 차례`와 같은 `요약` 버튼이 붙습니다. 비어 있으면 `진행 중인 세션이 없습니다.`가 나옵니다.
  - `열린 세션`: 저장된 요약 중 지금 Herdr 터미널에서 실행 중인 세션(탭이 열려 있는 것)에서 `내 차례`·`진행 중`에 나온 세션(상태 `working`·`blocked`·`done`)을 뺀, 대기 중(`idle`)이거나 상태가 없는 세션만 터미널이 속한 space 이름(없으면 세션 폴더와 맞는 space, 폴더 이름, `기타` 순)별로 묶어 최근 요약순으로 보여 줍니다. 탭이 닫힌 세션의 요약은 파일로는 남지만 보드에는 나오지 않고, 요약한 지 오래됐어도 탭이 열려 있으면 보입니다. 실행 중 세션 확인이 끝나기 전에는 `세션을 확인하는 중입니다.`, 남은 세션이 없으면 `대기 중인 세션의 요약이 없습니다.`가 나옵니다. 행마다 도구 아이콘, 제목, 요약한 지 지난 시간, 그 아래 `목표`/`한 일`/`다음`/`질문`(빈 값은 생략)이 나옵니다.
- 행을 우클릭하면 메뉴가 열리고, `세션 ID 복사`로 세션 ID(`claude --resume`·`codex resume`·`agy --conversation`에 넘기는 값)를 클립보드에 복사합니다. 어떤 세션인지 아직 확인되지 않은 행에서는 열리지 않습니다.
- 지금 보고 있는 세션(`focused().terminal`과 같은 터미널)의 행은 세 칸 모두에서 배경이 강조색(`theme().selected`)으로 칠해집니다. 모든 행은 좌우에 2px 바깥 여백을 두어 선택·hover 배경이 블록 가장자리에 닿지 않습니다.
- 글씨와 치수는 `main.js` 위쪽의 `FS` 상수에 모여 있습니다.
- 팝업은 열려 있는 동안 15초마다 실행 중 대응표를 다시 읽습니다.
- 패널 탭은 보이는 동안만 갱신합니다. 보이지 않다가 보이게 되면 목록과 실행 중 대응표를 한 번 읽고, 보이는 동안 15초마다 실행 중 대응표를 다시 읽으며, 새 요약이 저장되면(`context-board.tick`) 목록을 다시 읽습니다. 안 보일 때 바뀐 tick은 다시 보일 때 처리됩니다.
- 요약은 `~/.local/state/hee-herdr-tools/context/<도구>-<세션 id>.json` 에 세션마다 파일 하나로 저장되고, 30일이 지난 파일은 worker가 시작할 때 지웁니다.

## 조작

- 행 클릭: 그 세션의 터미널로 이동합니다(`pane.focus`, pane이 없으면 `terminal.peek`). 팝업은 이동 뒤 닫히고 패널은 그대로 둡니다.
- `요약` 버튼: 그 세션을 요약 간격과 상관없이 바로 요약하도록 worker에 요청합니다(세션 기록이 마지막 요약 뒤로 바뀌지 않았으면 건너뜁니다).
- 자동 요약 토글: 끄면 턴 종료로 생기는 자동 요약을 멈춥니다. `요약` 버튼은 꺼져 있어도 동작합니다.
- 새로고침: 요약 목록과 실행 중인 세션 대응표를 다시 읽습니다. 새 요약이 저장되면 열려 있는 보드는 스스로 목록을 다시 읽습니다.
- Esc: 닫기.
- 키 바인딩은 이 저장소가 관리하지 않습니다. 쓰려면 `keys.json`에 `"mod.open:context-board"` 를 직접 추가합니다.

## 사용량

- 요약은 턴이 끝난 세션마다 `claude -p`를 한 번 부릅니다. 호출 조합은 아래와 같고 한 번에 약 5초, 캐시 생성 토큰 약 6,600개를 씁니다.

  ```sh
  printf '%s' "$발췌" | claude -p "표준 입력의 세션 발췌를 요약하세요." --model haiku --no-session-persistence \
    --safe-mode --strict-mcp-config --system-prompt "$SYS" --tools "" --output-format json --json-schema "$SCHEMA"
  ```

  `--safe-mode --strict-mcp-config --system-prompt` 를 빼면 토큰이 약 60배로 늘어나므로 빼지 않습니다. 모델은 haiku이고 세션 기록은 남기지 않습니다(`--no-session-persistence`).
- 제한 장치
  - 같은 세션은 3분 안에 다시 요약하지 않습니다. 간격 안에 턴이 또 끝나면 남은 시간 뒤에 한 번만 다시 시도합니다.
  - 세션 기록이 마지막 요약 때와 같으면(수정 시각 동일) 호출하지 않습니다.
  - 동시에 하나만 실행하고, 같은 세션의 요청은 큐에서 합칩니다.
  - 시작할 때 이미 `blocked`·`done`인 에이전트는 요약하지 않습니다(이후 바뀐 것만).
  - 발췌는 처음 사용자 발화 3개와 마지막 12개 발화, 최대 12,000자이고 발화마다 앞 1,500자만 씁니다.
  - 보드의 자동 요약 토글로 언제든 자동 요약을 멈출 수 있습니다.

## 개인정보

- 발췌한 대화(사용자 발화와 에이전트 답변)는 `claude -p`를 통해 Anthropic으로 전송됩니다. Claude Code 세션뿐 아니라 Codex와 agy 세션의 대화 발췌도 마찬가지입니다. 민감한 내용을 다루는 세션이 있으면 자동 요약을 끄고 쓰십시오.
- 저장되는 요약에는 제목, 작업 폴더, 목표·한 일·다음·질문 문장이 들어 있어 로컬 파일로 남습니다.

## 구조

- `logic.js`는 herdr·gpui에 의존하지 않는 순수 로직입니다(`tests/context-board.test.js`가 임시 HOME에 가짜 기록을 만들어 스크립트까지 실제로 돌려 검증하고, 가짜 `claude`로 요약 호출도 검증합니다).
  - 발췌 스크립트 `CLAUDE_TURNS_SCRIPT`, `CODEX_TURNS_SCRIPT`, `AGY_TURNS_SCRIPT`: `sh -c SCRIPT context-board <home> <세션 id>` 로 실행하며 `@@`(수정 시각·기록 경로), `c`(cwd), `t`(제목), `m`(발화) 줄을 냅니다. 기록이 없으면 빈 출력입니다. Claude Code·Codex는 `jq`가 없으면 종료코드 3입니다.
  - 요약 스크립트 `SUMMARIZE_SCRIPT`, 저장 스크립트 `WRITE_SCRIPT`(임시 파일에 쓴 뒤 `mv`), `LIST_SCRIPT`, `PRUNE_SCRIPT`.
  - 파서와 판정 `parseTurns`, `buildDigest`, `parseSummary`, `detectTurnEnds`, `planRun`, `parseSummaries`, `waitingRows`, `workingRows`, `openGroups`.
  - 터미널 연결(`parseRunning`, `mapRunning`), space 선택(`pickSpace`), 포맷터는 `ai-sessions/logic.js`에서 복사했습니다. mod 사이의 import는 `herdr-app check`가 거부하기 때문입니다. 고칠 때는 두 파일을 함께 봅니다.
- 패널은 숨겨져도 copy와 타이머가 살아 있으므로, `logic.js`의 `isBlockShown(layout(), "context")`(레이아웃 트리에서 id가 `context`인 블록이 보이는지: `hidden`이면 아니고, stack은 active 자식만)와 `window()?.visible`로 보일 때만 읽습니다. `ai-sessions`의 `isModShown`과 같은 규칙이지만, worker 블록도 mod가 `context-board`라서 mod 이름이 아니라 블록 id로 찾습니다.
- worker는 1초 타이머와 render 양쪽에서 턴 종료를 확인하고(`system-notify`와 같은 방식, 같은 전이는 스냅샷 덕분에 한 번만 처리), 큐에서 한 번에 하나씩 처리합니다. 처리 순서는 실행 중 세션 확인(`RUNNING_SCRIPT`, 터미널 address에서 세션 id를 찾음), 발췌, 마지막 요약과 비교해 실행 여부 결정, 요약, 저장, `shared("context-board.tick")` 갱신입니다.
- 보드와 worker는 `shared`로만 대화합니다: `context-board.paused`(자동 요약 끔), `context-board.tick`(새 요약 저장 시각, 보드가 목록을 다시 읽는 신호), `context-board.request`(`{ address, at }`, `요약` 버튼 요청). 보드는 타이머로 폴링하지 않습니다.
- 각 도구의 기록 위치
  - Claude Code: `~/.claude/projects/<디렉터리>/<세션 id>.jsonl`. 사용자·에이전트 텍스트만 쓰고 도구 호출, 도구 결과, thinking, 사이드체인, 메타 줄, `<`로 시작하는 사용자 줄(명령 래퍼)은 뺍니다. 제목은 customTitle(마지막) > aiTitle(마지막).
  - Codex: `~/.codex/sessions/YYYY/MM/DD/rollout-...-<id>.jsonl`. `#`·`<`로 시작하는 사용자 본문(지침, 환경 정보)은 뺍니다. 제목은 `~/.codex/session_index.jsonl`의 `thread_name`.
  - agy: `~/.gemini/antigravity-cli/conversation_summaries.db`. 세션 id가 UUID 형식일 때만 SQL에 넣습니다. `-readonly`로 안 열리면 `ai-sessions`처럼 임시 폴더로 복사해 읽습니다.
- 레이아웃에 `context-worker` 블록이 있어야 자동 요약이 돕니다(`layouts/*/my-main.json`). 블록이 없으면 보드는 열리지만 새 요약이 쌓이지 않습니다.

## 의존

- macOS의 `/bin/sh`, `ps`, `find`, `stat`, `/usr/sbin/lsof`, `/usr/bin/jq`, `/usr/bin/sqlite3`.
- 사용자 셸 PATH(또는 `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`)의 `claude` 명령. 없으면 요약하지 않습니다(종료코드 127).
- 앱 홈의 도구 아이콘(`icons/claude.svg`, `icons/codex.svg`, `icons/antigravity.svg`)과 이 mod의 `refresh.svg`와 `context.svg`(탭 바 버튼 아이콘, `hee-tab-bar`가 그립니다).
