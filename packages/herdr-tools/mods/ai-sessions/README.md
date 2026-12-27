# ai-sessions

Claude Code, Codex, Antigravity CLI(agy)의 세션을 Herdr에서 마지막으로 쓴 순서로 보여 주고, 눌러서 터미널로 여는 mod입니다. 오른쪽 패널(Git 옆)의 Sessions 탭으로 뜹니다.

## 무엇을 하나

- 디스크에 남은 세션 기록을 읽어 한 목록에 모읍니다. 최근 30일 안에 수정된 것만, 도구별로 Claude 60개, Codex 40개, agy 40개까지 봅니다.
- 정렬: Herdr에서 마지막으로 쓴 시각(그 세션의 터미널에 마지막으로 포커스가 있던 시각)이 최근인 순서입니다. 실행 중이든 끝났든 같은 기준이고, 실행 중인 세션을 위로 올리지 않습니다. Herdr에서 쓴 기록이 없는 세션(기능 설치 전에 쓴 세션, Herdr 밖에서 쓴 세션)은 세션 기록이 바뀐 시각(Claude·Codex는 기록 파일의 수정 시각, agy는 DB의 `last_modified_time`)을 대신 씁니다. 시각이 같으면 `도구:id` 사전순입니다.
- 이미 Herdr 터미널에서 실행 중인 세션에는 상태색 점과 `실행 중` 글자가 붙습니다. 색은 같은 터미널의 에이전트 상태(working, blocked, done)를 따르고, 대기(idle)이거나 상태를 모르면 강조색입니다. 입력이 필요한 상태(blocked)는 툴팁에 `입력 필요`로 나옵니다.
- 각 행은 두 줄이고 높이는 48px(위아래 여백 4px씩)입니다. 첫 줄은 도구 아이콘, 제목, 정렬 기준 시각부터 지난 시간(`<1m`, `42m`, `5h`, `3d`) 또는 `실행 중` 표시이고, 둘째 줄은 세션의 space 이름이나 작업 폴더 이름(홈은 `~`)입니다. 툴팁에는 제목, 전체 경로, `Herdr에서 마지막 사용: <오늘이면 HH:MM, 아니면 M월 D일 HH:MM>`(기록이 없으면 `Herdr 사용 기록 없음: 세션 기록이 바뀐 시각 기준`), 클릭 동작이 나옵니다.
- 레이아웃의 `panel-body` stack 안 `sessions` 블록(`props.bare: true`)으로 뜨고, 탭 바의 `Sessions` 버튼(`sessions.svg` 아이콘)으로 여닫습니다. 패널의 최소 폭이 280px이라 거의 쓰이지 않지만, 블록 폭이 120px보다 좁으면 도구 아이콘만 세로로 보여 주고 실행 중인 세션은 아이콘 옆에 작은 점이 붙습니다. 사이드바 같은 곳에 직접 배치해도 동작합니다.

## 조작

- 실행 중인 세션을 클릭하면 새로 열지 않고 그 터미널로 이동합니다(다른 space나 탭이어도). pane이 없는 터미널(하위 에이전트)은 `terminal.peek`으로 엽니다.
- 저장된 세션을 클릭하면 새 탭에서 이어서 엽니다.
  - 열 위치: 세션 작업 폴더(cwd)를 `folder`로 가진 로컬 space, 없으면 그 폴더에서 열려 있는 pane의 탭이 속한 space입니다. 후보가 여럿이면 지금 보는 space를 먼저, 그다음 첫 번째를 씁니다. 맞는 space가 없으면 지금 보는 space에 새 탭을 엽니다. space가 하나도 없으면 새 space를 만듭니다.
  - 폴더가 없어졌으면 `세션 폴더가 없습니다` 알림을 띄우고 열지 않습니다.
  - 작업 폴더를 알 수 없는 세션(agy 일부)은 폴더 지정 없이 열립니다.
  - 같은 세션을 연달아 눌러 탭이 두 개 생기지 않도록, 연 직후 4초 동안은 `여는 중…`으로 표시하고 클릭을 무시합니다.
- 지금 보고 있는 터미널에서 실행 중인 세션의 행(접힌 상태의 아이콘 포함)은 `context-board`처럼 배경이 `theme().selected`로 칠해집니다.
- 행(접힌 상태의 아이콘 포함)을 우클릭하면 메뉴가 열리고, `세션 ID 복사`로 세션 ID(`claude --resume`·`codex resume`·`agy --conversation`에 넘기는 값)를 클립보드에 복사합니다.
- 머리줄(높이 32px)의 오른쪽에는 왼쪽부터 필터 드롭다운 버튼, 마지막 업데이트 시각(`HH:MM`, 저장 세션 스캔이 마지막으로 끝난 시각이고 툴팁에 초까지 나옵니다. 한 번도 끝나지 않았으면 안 보임), 새로고침 버튼이 있습니다.
- 필터 버튼(필터 아이콘, 기본값과 다른 조건이 있으면 그 개수와 강조 배경)을 누르면 팝업 메뉴(폭 192px)가 열립니다. 위에서부터 작은 제목이 붙은 네 섹션과 `필터 초기화`가 구분선으로 나뉩니다. 항목을 눌러도 메뉴는 열린 채로 바뀌고, Esc로 닫습니다. 조건은 서비스(여러 개면 OR), 활성화 상태, 활성화 기간, 현재 space 폴더 조건을 모두(AND) 만족하는 세션만 보입니다.
  - 서비스: `Claude`, `Codex`, `agy` 도구 아이콘 버튼이 가로로 놓입니다(이름은 툴팁과 접근성 라벨). 여러 개를 켤 수 있고 켠 버튼은 배경이 진해집니다. 하나도 켜지 않으면 모든 서비스가 보입니다.
  - 활성화 상태: `실행 중` / `종료됨` / `모두` 중 하나만 고르는 토글(기본 `모두`). 토글은 회색 바탕 위에서 선택된 칸만 메뉴 바탕색으로 떠 보입니다. `실행 중`은 열려 있는 터미널이 있는 세션, `종료됨`은 없는 세션입니다.
  - 세션 활성화 기간: `~24h` / `~72h` / `~1w` / `all` 중 하나만 고르는 토글(기본 `~1w`). 정렬 기준 시각(Herdr에서 마지막으로 쓴 시각, 없으면 세션 기록이 바뀐 시각)이 지금에서 그 기간을 뺀 시각 이후인 세션만 보이고(경계 포함), 실행 중인 세션에도 같은 기준을 적용합니다. `all`은 기간으로 거르지 않으며, 읽는 범위는 그대로 최근 30일입니다.
  - 기타: `현재 space 폴더 세션만 표시`는 행의 space(실행 중이면 터미널이 속한 space, 아니면 세션 폴더와 맞는 space)가 지금 보는 space인 세션만 남깁니다.
  - `필터 초기화`(왼쪽에 x 아이콘, Herdr 기본 `mods/workspace-chrome/x.svg`): 모든 값을 기본값(서비스 없음, `모두`, `~1w`, 현재 space 폴더 끔)으로 되돌립니다. 이미 기본값이면 눌리지 않습니다.
  - 조건에 맞는 세션이 없으면 `조건에 맞는 세션이 없습니다.`가 나오고, 아직 읽기 전이면 `세션을 불러오는 중입니다.`, 필터 전에도 세션이 없으면 `표시할 세션이 없습니다.` 안내가 나옵니다.
- 새로고침 버튼은 저장 세션을 바로 다시 읽습니다(읽는 동안 아이콘이 돕니다).

## 구조

- `logic.js`는 herdr·gpui에 의존하지 않는 순수 로직입니다. 스캔용 셸 스크립트(`sh -c SCRIPT ai-sessions <인자...>`, `$1`은 `home()`), 출력 파서, 터미널 연결, space 선택, 포맷터가 들어 있고 `tests/ai-sessions.test.js`가 임시 HOME에 가짜 기록을 만들어 스크립트까지 실제로 돌려 검증합니다.
- 패널 탭은 숨겨져도(패널을 닫거나 다른 탭이 선택돼도) mod와 타이머가 계속 살아 있으므로, `isModShown(layout(), "ai-sessions")`로 이 블록이 실제로 보이는지 확인해 보이지 않을 때는 스캔을 쉽니다(창이 보이지 않을 때도 쉼). 보이지 않다가 보이게 되면 실행 중 스캔을 바로 한 번 돌리고, 마지막 저장 스캔이 60초보다 오래됐으면 저장 스캔도 돕니다.
- 필터 상태는 `shared("ai-sessions.filters")`에 `{ tools, status, period, currentSpace }` 객체로 저장됩니다(`tools`는 `claude`·`codex`·`agy` 키 배열, `status`는 `all`·`running`·`ended`, `period`는 `24h`·`72h`·`1w`·`all`, `currentSpace`는 불리언). Herdr가 이 값을 `shared.json`에 써 두므로 재시작 뒤에도 유지됩니다. `normalizeFilters`는 무엇이 와도 완전한 객체를 돌려주고 모르는 값은 기본값으로 둡니다. 예전 배열 형식(`["claude", "running", "today", "currentSpace", "notRunning"]` 등)은 도구 키는 `tools`로, `running`은 상태 `running`, `notRunning`은 `ended`(둘 다 있으면 먼저 나온 것), `currentSpace`는 `true`로 옮기고 `today`는 버리며 기간은 기본값으로 둡니다. 필터 메뉴는 mod가 자기 자신을 `props { menu: true }`인 팝업으로 열어 그리는 인스턴스(`menu.js`)이고 스캔이나 타이머를 돌리지 않습니다. 메뉴가 `setShared`로 바꾸면 목록 인스턴스가 render에서 shared를 읽어 적용합니다. 조건 계산은 `logic.js`의 `applyFilters`, 머리줄 배지는 `activeFilterCount`, 메뉴 높이는 `menuHeight`(제목 4줄, 서비스 아이콘 줄, 세그먼트 2줄, 항목 2줄, 구분선 4개, 위아래 여백)입니다.
- 저장 세션 스캔은 보일 때 60초마다, 새로고침 버튼과 세션을 연 직후에 돕니다.
  - Claude Code: `~/.claude/projects/<인코딩된 경로>/<세션 id>.jsonl`. 2단계로 읽습니다. 먼저 `find`와 `stat`으로 최근 30일 파일의 수정 시각과 경로만 받아 최신 60개를 고르고, 캐시와 수정 시각이 다른 파일만 `grep`으로 파싱합니다(cwd, entrypoint, 제목). 지금 실행 중인 세션의 파일은 60개 한도와 상관없이 항상 넣습니다. 헤드리스(`claude -p`, entrypoint `sdk-cli`) 세션은 빼고, 캐시로 헤드리스임을 아는 파일은 한도 칸을 차지하지 않게 건너뛰어 다음 파일로 채웁니다(한 번에 최대 3라운드). 캐시가 빈 첫 스캔은 수 초가 걸리고, 그 뒤로는 바뀐 파일만 읽습니다. 제목은 customTitle(마지막) > aiTitle(마지막) > 첫 사용자 프롬프트 > `(제목 없음)` 순입니다. 디렉터리 이름이 `-`로 시작하므로 항상 절대경로로 다룹니다.
  - Codex: `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`의 첫 줄(`session_meta`)에서 `thread_source`가 `user`이고 `source`가 `exec`가 아닌 것만 씁니다. 제목은 `~/.codex/session_index.jsonl`(마지막 3000줄, 같은 id는 마지막 줄)의 `thread_name`, 없으면 첫 사용자 입력(`#`·`<`로 시작하지 않는 것)입니다.
  - agy: `~/.gemini/antigravity-cli/conversation_summaries.db`를 `sqlite3`로 읽습니다(중첩·종료된 대화 제외). 제목이 비면 preview를 씁니다. DB가 WAL 모드이고 `-shm` 파일이 없으면 `-readonly`로 열리지 않아서, 그때는 임시 폴더로 복사해 읽습니다. DB가 없으면 빈 목록입니다. 같은 폴더의 `history.jsonl`(대화형 입력 기록)에 `conversationId`가 한 번도 나오지 않은 대화는 `agy -p` 같은 비대화형 실행이 남긴 것이라 목록에서 뺍니다(`history.jsonl`이 없으면 거르지 않음). 대화형으로 막 시작해 입력이 아직 없는 세션은 저장 목록에선 빠지지만, 실행 중이면 최소 행으로 보입니다.
- 실행 중 스캔은 보일 때 5초마다, `sh` 한 번의 exec로 끝냅니다. `ps`로 부모 표를 만들고, Claude는 `~/.claude/sessions/<pid>.json`(살아 있는 pid만), Codex는 `lsof`로 열린 `rollout-...-<uuid>.jsonl`, agy는 `lsof`로 열린 `antigravity-cli/presence/<uuid>.lock`에서 (도구, pid, 세션 id)를 얻습니다. `ps`의 시작 시각(`LC_ALL=C TZ=UTC`의 `lstart`)이 sessions json의 `procStart`와 다르면 PID가 재사용된 낡은 파일이라 뺍니다(`procStart`가 없으면 비교하지 않음). `entrypoint`가 `sdk`로 시작하는 Claude(`claude -p`)와, 같은 `sh`에서 `ps -ww -o pid=,args=`로 읽은 명령줄이 비대화형인 agy(`-p`·`--print`·`--prompt`, `=값` 포함. `--prompt-interactive`·`-i`는 대화형)와 Codex(`codex exec`·`e`)도 뺍니다. 명령줄을 얻지 못한 pid는 포함합니다. 마지막으로 성공한 스캔이 15초(`RUNNING_STALE_MS`)보다 오래됐으면(스캔 실패, 패널 숨김) 실행 중 정보를 쓰지 않아 어떤 행도 `실행 중`이 아닙니다. 각 pid에서 부모로 최대 32단계 올라가며 Herdr 터미널의 셸 pid나 foreground pid와 만나면 그 터미널에 연결합니다. 화면 밖(`herdr.space`·`herdr.tab` 라벨이 없는) 터미널과 원격 터미널은 제외합니다.
- 저장 기록이 없는데 실행 중인 세션(아주 오래된 세션을 재개한 경우 등)은 터미널 제목과 폴더로 최소 행을 만들어 목록에 넣습니다. 시각은 터미널의 상태 변경 시각, 없으면 터미널을 만든 시각을 씁니다. 실행 중 스캔에서 목록에 없는 Claude 세션을 처음 보면 저장 세션 스캔을 한 번 더 돌립니다.
- Herdr에서 마지막으로 쓴 시각: Herdr는 포커스 시각을 주지 않으므로 mod가 기록합니다.
  - 2초마다(패널이 숨겨져도) 창이 보이고 앞에 있으면(`window().visible`·`active`) `focused().terminal`의 주소와 지금 시각을 메모리의 `focusAt`에 남깁니다. exec 없이 읽기만 합니다.
  - 실행 중 정보가 신선하면 바로, 아니면 다음 실행 중 스캔(패널이 다시 보이게 될 때 포함)에서 `attributeUse`가 `focusAt`을 세션 키로 옮깁니다. 그 터미널을 본 시각이 세션 프로세스의 시작 시각(`ps` lstart) 이후일 때만 옮기므로, 같은 터미널에서 나중에 시작한 세션이 이전 시각을 물려받지 않습니다. 시작 시각을 모르면 비교하지 않습니다.
  - 기록은 `shared("ai-sessions.lastUsed")`에 `{ "<도구>:<id>": ms }`로 저장되어 재시작과 세션 종료 뒤에도 남습니다. 메모리의 값은 바로 정렬에 쓰고, shared에는 30초에 한 번까지만 쓰며 mod가 닫힐 때 남은 것을 씁니다. 쓸 때 저장된 값과 키마다 늦은 쪽으로 합치고(`mergeLastUsed`), 30일보다 오래된 기록은 버립니다.
  - 포커스만 해도 쓴 것으로 칩니다. 창이 다른 앱 뒤에 있거나 가려져 있는 동안은 기록하지 않습니다.
- render는 스캔 결과로 만든 목록과 live 데이터(`spaces`, `panes`, `agents`, `terminals`)만 조합하고 무거운 계산을 하지 않습니다.

## 원본

herdr 내장 mod의 복제본이 아니라 이 저장소에서 새로 작성한 mod입니다. 행·머리줄 모양은 내장 `sheet-side`(heading, agents 목록)를 따르되 오른쪽 패널의 다른 mod와 맞게 머리줄 높이를 32px로 했고, 도구 아이콘은 앱 홈의 `icons/claude.svg`, `codex.svg`, `antigravity.svg`를 씁니다.

## 의존

- macOS의 `/bin/sh`, `ps`, `find`, `stat`, `grep`, `sed`, `/usr/sbin/lsof`, `/usr/bin/sqlite3`.
- 탭 바 버튼은 `hee-tab-bar` mod가 그립니다(`Sessions` 아이콘은 이 mod의 `sessions.svg`).
- 앱 홈의 도구 아이콘(`icons/claude.svg`, `icons/codex.svg`, `icons/antigravity.svg`).
- 세션을 여는 `claude`, `codex`, `agy` 명령(사용자 셸의 PATH).
