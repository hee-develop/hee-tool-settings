# pr-preview

PR을 올리기 전에 지금 작업을 한 번 훑어보는 mod입니다. 오른쪽 패널의 `PR` 탭에 브랜치의 PR 본문 초안과 변경 파일 목록을 보여 주고, 파일을 누르면 왼쪽 작업 영역의 탭에 그 파일의 diff를 엽니다. GitHub의 PR 화면처럼 "배경, 무엇을, 어떻게"를 먼저 읽고 파일을 살펴보는 흐름입니다. 보기 전용이며 실제 PR 생성과는 연결되지 않습니다.

## 기능

- **대상 저장소**: 지금 포커스된 터미널의 폴더에서 `git rev-parse --show-toplevel`로 정합니다(worktree도 그 폴더 자체가 대상). 포커스가 다른 저장소의 터미널로 옮겨 가면 따라갑니다. 포커스가 diff 탭이나 패널에 있으면 마지막으로 보던 저장소를 유지합니다. 원격 machine의 space는 지원하지 않습니다.
- **비교 기준**: `origin/HEAD`가 가리키는 브랜치, 없으면 `origin/main`, `origin/master`, `main`, `master` 순입니다. `merge-base <기준> HEAD`부터 작업 폴더까지 비교하며, 커밋하지 않은 변경은 포함하고 추적하지 않는 파일(untracked)은 전부 추가로 칩니다.
- **머리줄**: `브랜치 → 기준`, 커밋 수, 파일 수, `+`/`−` 합계, 커밋하지 않은 변경이 있는 파일 수, 새로고침 버튼.
- **PR 본문 초안**: Claude(sonnet)가 `배경`, `무엇을 바꿨나`, `어떻게 바꿨나`, `확인할 것` 고정 섹션으로 씁니다. 커밋 메시지, 변경 통계, diff, 같은 폴더의 최근 세션 발췌를 근거로 하고, 근거가 없는 항목은 비워 `없음`으로 보입니다.
- **변경 파일 목록**: 상태(A 추가, M 수정, D 삭제, R 이름 변경), 경로(폴더는 흐리게), `+`/`−`, 커밋하지 않은 변경이 있으면 빨간 점. 파일을 누르면 diff 탭이 열립니다. 400개까지 표시합니다.
- **diff 탭**: unified diff, 양쪽 줄 번호, 추가·삭제 배경색, hunk 머리줄, 터미널 글꼴, 가로 스크롤, 큰 파일은 가상 목록입니다. 머리에 파일 경로, `+`/`−`, "커밋하지 않은 변경 포함" 또는 "커밋됨"이 보입니다. 추적하지 않는 파일은 전체가 추가로, 바이너리는 "바이너리 파일입니다."로 보입니다. 이 space에 pr-preview diff 탭이 이미 있으면 새 탭을 만들지 않고 그 탭의 내용을 바꾸고 선택합니다(space마다 하나, 탭 이름도 파일 이름으로 바뀝니다).
- **보일 때만 동작**: 패널이 숨겨지면 폴더 감시를 취소하고 git도 실행하지 않습니다. 보이는 동안에는 폴더를 감시해(`watchFolder`, 0.8초 모아서) 목록과 열린 diff를 갱신합니다. 본문 초안은 자동으로 다시 만들지 않고, 변경이 생기면 "초안을 만든 뒤 변경이 있습니다" 안내와 `다시 만들기` 버튼만 띄웁니다.

## 조작

- 탭 바의 `PR` 버튼으로 패널을 열고 닫습니다. 패널은 Sessions 다음 버튼입니다.
- 파일 행 클릭: diff 탭 열기(또는 기존 diff 탭 전환). 머리줄·diff 탭의 새로고침 버튼: 다시 읽기. `다시 만들기`: 현재 변경으로 본문을 새로 만들기.
- 빈 상태 문구: git 저장소가 아님, 기준 브랜치 없음(또는 공통 조상 없음), 기준과 바뀐 것이 없음.

## 본문 초안이 만들어지는 때와 사용량

- 패널이 보이게 되었을 때, 또는 다른 저장소로 옮겨 갔을 때 자동으로 만듭니다. 같은 저장소 안에서 폴더만 바뀌거나 감시로 목록이 갱신될 때는 만들지 않습니다.
- 캐시의 `diffHash`가 지금과 같으면 호출하지 않고 저장한 초안을 씁니다. `diffHash`는 merge-base, `git diff <merge-base>` 출력(커밋하지 않은 변경 포함), 추적하지 않는 파일의 경로·크기·수정 시각으로 만든 sha256입니다.
- 같은 저장소의 생성이 진행 중이면(shared `pr-preview.gen`, 150초 안) 다시 부르지 않습니다. 패널을 닫아도 진행 중인 호출은 끝까지 두고 결과를 캐시에 저장합니다. 실패하면 이유(claude 없음은 종료코드 127, 시간 초과 120초, 해석 실패 등)를 화면에 보여 주며, 캐시에는 저장하지 않습니다.
- 호출: `claude -p ... --model sonnet --no-session-persistence --safe-mode --strict-mcp-config --system-prompt <...> --tools "" --output-format json --json-schema <...>`, 입력은 표준 입력입니다. `--safe-mode --strict-mcp-config --system-prompt`를 빼면 캐시 생성 토큰이 약 60배가 되므로(hee-sidebar의 요약과 같은 조합) 반드시 유지합니다.
- 입력 길이: diff 본문은 60,000자 예산입니다. 넘으면 파일 크기에 비례해 줄 단위로 잘라 잘렸다고 표시하고, 잠금 파일·생성물·바이너리(`package-lock.json`, `*.lock`, `dist/`, `*.min.js`, 이미지 등)는 stat만 보냅니다. 세션 발췌는 합계 20,000자입니다.
- 세션 발췌: 작업 폴더(root)가 cwd와 정확히 같은 Claude Code·Codex·Antigravity CLI 세션 중, 기록 파일 수정 시각이 merge-base 커밋 시각 이후인 것 최근 3개에서 사용자 발화와 어시스턴트 텍스트를 뽑습니다. 발췌 스크립트는 `hee-sidebar/summary.js`에서 복사했습니다(mod 사이의 import가 안 되므로 `sessions.js` 앞부분에 출처를 적어 두었습니다). 고칠 때는 두 파일을 함께 봅니다.
- 저장소가 커서 diff를 불러오는 데 오래 걸리는 경우를 위해 git 읽기 명령은 `--no-optional-locks`, `core.fsmonitor=false`, `diff.noprefix=false`, `--no-ext-diff`, `--no-textconv`, `--no-color` 등으로 저장소 설정의 영향을 줄여 실행합니다.

## 성능과 개발 창에서 시험할 때

- 저장소 읽기는 셸 호출 2번이 전부입니다(`META_SCRIPT`: 루트·브랜치·ref, `DATA_SCRIPT`: merge-base 이후의 numstat·name-status·status·커밋 수·diffHash를 병렬로). diff 탭은 상태 확인과 `git diff`를 동시에 돌립니다. 읽기에 20초가 넘으면 패널에 이유가 빨간 글씨로 나옵니다.
- `dev-window.sh`로 띄운 숨긴 창은 프레임을 그리지 않으면 mod의 render와 비동기 작업이 진행되지 않습니다. 화면을 바꾼 뒤 `herdr-app shot`을 한 번 찍어 프레임을 그리게 하고, 몇 초 뒤 다시 찍어야 결과가 보입니다(첫 캡처만 보면 "불러오는 중"이나 "diff를 읽는 중"에서 멈춘 것처럼 보입니다).

## 상태 파일

- 초안 캐시: `~/.local/state/hee-herdr-tools/pr-preview/<root 경로 sha256 앞 16자>.json` — `{ diffHash, draft: { background, what, how, verify }, createdAt, base, head }`. 지워도 다음에 다시 만들 뿐입니다. 자동으로 정리하지 않습니다.
- shared 키: `pr-preview.gen`(진행 중인 생성), `pr-preview.diff.<space id>`(diff 탭 재사용), `pr-preview.force-visible`(검증용. 숨긴 개발 창은 `window().visible`이 false라서, 개발 창의 `shared.json`에 `true`를 넣으면 보이는 것으로 봅니다).

## 구조

- `main.js`: props로 역할 분기. `props.diff`면 diff 탭, 아니면 패널. `close`는 폴더 감시 취소에만 씁니다.
- `panel.js`(패널), `diff.js`(diff 탭), `repo.js`(git·claude 호출), `logic.js`(순수 로직과 셸 스크립트), `sessions.js`(세션 발췌).
- 테스트: `tests/pr-preview.test.js`.

## 아이콘

`pr.svg`(풀 리퀘스트 모양)와 `refresh.svg`(두 화살표가 도는 원)는 이 저장소에서 직접 그린 아이콘입니다. 외부 아이콘 세트를 복사하지 않았습니다.
