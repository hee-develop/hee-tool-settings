# hee-tool-settings

개인 개발 도구 설정·확장을 모아 관리하는 모노레포(`packages/claude-tools/`, `packages/herdr-tools/`, `packages/agy-tools/`, `packages/shell-tools/`)입니다. 구조와 설치 방법은 [README](README.md)와 각 패키지의 README를 봅니다.

## Herdr 작업 전

- mod·레이아웃을 만들거나 고치기 전에 `~/.config/herdr-app/AGENTS.md`를 먼저 읽습니다. Herdr가 버전마다 다시 쓰는 파일이라 기억에 의존하지 않습니다.
- mod·레이아웃을 시험할 창은 `sh packages/herdr-tools/dev/dev-window.sh start <개발용 폴더>`로 띄우고 `stop <개발용 폴더>`로 끕니다. 사용자가 쓰는 창에서 시험하지 않습니다.
  - `/Applications/Herdr.app/Contents/MacOS/Herdr`를 직접 실행하지 않습니다. 앱이 앞으로 나와 포커스를 가져갑니다. 스크립트는 포커스를 뺏지 않고 창을 숨긴 채로 띄웁니다.
  - `start`가 출력한 `export` 줄을 적용한 뒤 `herdr-app do`·`herdr-app shot`을 씁니다. 숨긴 창에서도 동작합니다. 첫 캡처에는 아이콘이 덜 그려질 수 있으므로 1초쯤 뒤에 다시 찍습니다.
  - 개발 창에 설치할 때는 `HEE_HERDR_TOOLS_HOME=<개발용 폴더> sh packages/herdr-tools/scripts/hee-herdr-tools.sh install --skip-notify --no-patch-statusline --no-register-hooks`를 씁니다.

## 저장소와 설치본 동기화

- 이 저장소는 설치본과 자동으로 동기화되지 않습니다. 루트 통합 스크립트 `sh scripts/hee-tool-settings.sh <status|install|capture>`(또는 `--package claude-tools`·`--package herdr-tools`·`--package agy-tools`·`--package shell-tools`)로 동기화하며, 대상 홈 루트는 각 패키지 변수(`HEE_CLAUDE_TOOLS_HOME`·`HEE_HERDR_TOOLS_HOME`·`HEE_AGY_TOOLS_HOME`·`HEE_SHELL_TOOLS_HOME`)가 없을 때 `HEE_TOOL_SETTINGS_HOME`(기본 `$HOME`)을 씁니다.
- `claude-tools`(`packages/claude-tools/`): Claude Code는 `~/.claude/{statusline-command.sh,settings.json}`의 설치본을 읽으며, 이 저장소를 직접 읽지 않습니다.
  - 저장소를 고친 뒤 반영하려면 `sh packages/claude-tools/scripts/claude-tools.sh install`(또는 `sh scripts/hee-tool-settings.sh install --package claude-tools`)을 실행합니다.
  - `herdr-tools`의 상태줄 패치도 같은 파일을 고칩니다. 캐시 기록 블록을 바꿀 때는 `patch-statusline.sh --check`가 저장소 사본에서 통과하는지 테스트로 확인합니다.
- `herdr-tools`(`packages/herdr-tools/`): Herdr는 `~/.config/herdr-app` 아래의 설치본을 읽고, 이 저장소를 직접 읽지 않습니다.
  - 저장소를 고쳐도 Herdr에는 반영되지 않습니다. 반영하려면 `sh packages/herdr-tools/scripts/hee-herdr-tools.sh install`(일부만이면 `--only 이름`, 또는 `sh scripts/hee-tool-settings.sh install --package herdr-tools`)로 설치한 뒤 Herdr를 재시작합니다.
  - `install`은 mod를 `~/.config/herdr-app/mods`로 rsync 복사하고, 레이아웃·`herdr-window`·알림 헬퍼도 복사합니다. 두 번째 창(`~/.config/herdr-app-2/mods`)의 mod는 저장소가 아니라 메인 설치본을 가리키는 링크입니다.
  - `install`은 `packages/herdr-tools/extensions/herdr-resume/herdr-resume.sh`를 `~/.claude/scripts/herdr-resume.sh`로 복사하고, Claude Code·Codex·Antigravity CLI 설정에 복원 훅을 등록합니다(`--no-register-hooks`로 생략). 이 설치본도 저장소와 동기화되지 않으며 `status`·`capture` 대상입니다.
  - `install`은 `keys.json`에서 `packages/herdr-tools/extensions/keybindings/keybindings.json`에 적힌 단축키만 바꿉니다(`--no-patch-keys`로 생략). `status`도 그 키만 비교하고 `capture`는 가져오지 않습니다. 나머지 단축키는 이 저장소가 관리하지 않습니다.
  - `install`은 저장소에 있는 mod만 복사하고, 저장소에 없는 mod를 설치본에서 지우지 않습니다. 저장소에서 mod를 지웠다면 설치본에서도 따로 지웁니다.
- `agy-tools`(`packages/agy-tools/`): Antigravity CLI(`agy`)는 `~/.gemini/antigravity-cli/{statusline.sh,title.sh,ko-title.py,settings.json}`과 `~/.gemini/config/hooks.json`의 설치본을 읽으며, 이 저장소를 직접 읽지 않습니다.
  - 저장소를 고친 뒤 반영하려면 `sh packages/agy-tools/scripts/agy-tools.sh install`(일부만이면 `--only 이름`, 또는 `sh scripts/hee-tool-settings.sh install --package agy-tools`)을 실행합니다.
- `shell-tools`(`packages/shell-tools/`): zsh는 `~/.zshrc`가 source하는 `~/.config/hee-tool-settings/aliases.zsh` 설치본을 읽으며, 이 저장소를 직접 읽지 않습니다.
  - 저장소를 고친 뒤 반영하려면 `sh packages/shell-tools/scripts/shell-tools.sh install`(또는 `sh scripts/hee-tool-settings.sh install --package shell-tools`)을 실행하고, `source ~/.zshrc` 하거나 새 터미널을 엽니다.
  - `install`은 `~/.zshrc`에 source 줄을 등록하고, 저장소 alias 줄과 완전히 같은 줄만 제거합니다. `capture`는 `aliases.zsh`만 가져오고 `.zshrc`는 가져오지 않습니다.
- 설치본을 직접 고친 내용은 저장소에 없습니다. `capture`(`sh scripts/hee-tool-settings.sh capture` 또는 각 패키지 스크립트의 `capture`)로 설치본을 저장소로 가져온 뒤 커밋합니다. `capture`는 저장소 파일을 덮어쓰므로, 커밋하지 않은 변경이 있으면 `--force` 없이는 멈춥니다.
- 둘은 서로 다를 수 있습니다. 설치된 동작을 저장소 코드로 설명하거나 저장소를 고치기 전에 `status`(`sh scripts/hee-tool-settings.sh status`)로 차이를 확인합니다. 차이가 있으면 종료코드 1입니다.

## 알림 헬퍼 빌드 (`packages/herdr-tools/extensions/notify-helper`)

- 헬퍼는 `build.sh`로만 빌드합니다. `swiftc`를 직접 부르지 않습니다. `build.sh`가 `Info.plist`의 `LSMinimumSystemVersion`(12.0)을 `-target`으로 넘깁니다.
- 타깃 없이 빌드하면 툴체인에 따라 최소 버전이 현재 OS보다 높게(macOS 27.2.1에서 28.0) 잡힙니다. 그러면 앱이 열리지 않고(`-10825`) 알림 권한이 거부되어(exit 3) Needs you 알림이 오지 않습니다.
- 빌드·설치 후에는 `otool -l <바이너리> | grep -A3 LC_BUILD_VERSION | grep minos`가 `12.0`인지 확인합니다.
- 앱 아이콘은 빌드할 때 설치된 Herdr.app에서 복사합니다. 저장소에 커밋하지 않습니다.
- 두 번째 창에는 `system-notify`를 넣지 않습니다. 알림은 메인 창에서만 보냅니다.

## 공개 저장소 점검

- 이 저장소는 공개입니다. 커밋 전에 `sh dev/scan-private.sh`를 실행해 절대경로(`/Users/`), `soomgo`, 이메일, 토큰 패턴을 점검합니다. 발견이 있으면 종료코드 1입니다.
- 코드, 테스트 픽스처, 주석, 문서, 커밋 메시지, PR 본문, 스크린샷에 개인정보를 넣지 않습니다. 실제 사용자 이름, 홈 경로, 이메일, 토큰, 사내 정보가 해당합니다. 예시 값은 `/Users/x`, `test@example.invalid`처럼 가짜 값을 씁니다.
- 테스트 픽스처와 주석의 예시 경로·이메일(`packages/herdr-tools/tests/*.test.js`, `packages/herdr-tools/mods/git-graph/repos.js`)은 스캔에 걸리는 것이 정상입니다. 새로 걸린 항목은 예시 값인지, 실제 값이 섞였는지 확인합니다.
- 스캔은 `/Users/` 경로, `soomgo`, 이메일, 토큰 패턴만 찾습니다. 경로 없이 사용자 이름만 쓴 경우는 못 잡으므로 `git grep`으로 직접 확인합니다.
- 공개된 이력은 되돌리기 어렵습니다. 한 번 커밋하면 노출된 것으로 보고, 커밋 전에 막습니다.

## Git·PR

- 원격은 개인 계정의 저장소입니다. 활성 gh 계정이 회사 계정일 수 있으므로 계정을 전환하지 않고, gh 명령에는 개인 계정의 토큰을 지정합니다(`GH_TOKEN=$(gh auth token -u <개인 계정>)`).
- 커밋 제목은 Conventional Commits를 따릅니다. 접두어(`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:` 등)는 영어로, 제목은 한글로 씁니다. 예: `docs: 저장소 CLAUDE.md 추가` 이 규칙은 브랜치의 커밋에만 적용됩니다. main에는 PR 제목이 남습니다.
- PR 제목에는 접두어를 붙이지 않고 평문으로 씁니다. 예: `CLAUDE.md 추가`, `알림 헬퍼가 알림을 보내지 못하는 문제 수정`, `herdr 세션을 읽으면 macOS의 알림을 제거하는 기능 추가`
- 병합은 squash만 허용됩니다. 작업은 브랜치에서 하고 PR로 병합합니다.
- 작업은 반드시 worktree에서 합니다. 본체 폴더는 다른 세션이 동시에 쓰고 있을 수 있어, 거기서 브랜치를 바꾸면 그 세션의 미커밋 변경이 엉뚱한 브랜치에 섞입니다.
  - 시작할 때 `git worktree add ../hee-tool-settings-wt/<이름> -b <브랜치> origin/main`으로 폴더를 따로 만들고, git·테스트·설치 명령은 그 폴더에서만 실행합니다.
  - 본체 폴더에서는 `git switch`·`checkout`·`stash`·`reset`·`commit`을 하지 않습니다.
  - 서브에이전트에 맡길 때도 worktree 경로를 넘기고, 본체 폴더에서 git 명령을 쓰지 말라고 적습니다.
  - PR이 병합되면 `git worktree remove <경로>`로 정리합니다.
- 저장소 설정이 squash 커밋 제목으로 PR 제목을, 본문으로 브랜치 커밋 메시지 목록을 씁니다. 그래서 `gh pr merge --squash`에 `--subject`를 넣지 않습니다. 넣으면 설정을 덮어써서 main 제목이 PR 제목과 달라집니다.
- `--body ""`로 본문을 비우지 않습니다. 브랜치 커밋 본문과 `Co-Authored-By` 트레일러가 main에서 사라집니다.
- main에 남는 제목은 PR 제목 하나뿐이고 병합 뒤에는 고칠 수 없으므로, 병합 전에 PR 제목에 접두어가 없는지 확인합니다.
- 버그 수정 PR 본문은 `문제`, `기대결과`, `확인` 순서로 쓰고, 확인하지 못한 것은 `확인`에 적습니다.
- `packages/herdr-tools/{mods,extensions,layouts}/`, `packages/agy-tools/{statusline,title}/`, `packages/claude-tools/statusline/` 아래 파일을 바꾼 PR에는 본문에 스크린샷을 넣습니다. 형식은 `.github/pull_request_template.md`를 따릅니다.
  - PR을 만든 뒤 `gh pr edit <번호> --body-file <본문> --attach './파일.png#설명'`으로 올립니다. 이미지를 브랜치에 커밋하지 않습니다.
  - 올린 이미지는 표 안의 `<img src="..." width=300 />`로 넣습니다.
  - 찍기 전에 홈 경로, 사용자 이름, 이메일, 토큰, 사내 정보가 화면에 보이지 않는지 확인합니다.
  - 찍을 수 없으면 `## 스크린샷` 섹션에 `스크린샷 없음: <사유>`를 한 줄 적습니다. 사유 없이 섹션을 비우지 않습니다.
  - 병합 전에 대상 PR 본문에 이미지나 사유가 있는지 확인합니다. 둘 다 없으면 병합하지 않습니다.
