# herdr-tools

`hee-tool-settings` 모노레포의 패키지로, macOS용 Herdr에 Git 도구, 커스텀 탭 바, 에이전트 알림을 더하는 개인 mod 모음입니다. 이 기능을 한 화면에서 쓰도록 구성한 `my-main` 레이아웃도 제공합니다.

## 기능

### Git

<table>
<tr><th>이름</th><th>하는 일</th></tr>
<tr>
<td nowrap><img src="docs/icons/branch-switch.svg" width="16" height="16" alt=""> <a href="mods/branch-switch/README.md">branch-switch</a></td>
<td>빠른 브랜치 전환을 위한 플로팅 툴바</td>
</tr>
<tr>
<td nowrap><img src="docs/icons/git-graph.svg" width="16" height="16" alt=""> <a href="mods/git-graph/README.md">git-graph</a></td>
<td>Git 커밋 그래프와 브랜치 필터</td>
</tr>
</table>

### AI 에이전트

<table>
<tr><th>이름</th><th>하는 일</th></tr>
<tr>
<td nowrap><img src="docs/icons/ai-sessions.svg" width="16" height="16" alt=""> <a href="mods/ai-sessions/README.md">ai-sessions</a></td>
<td>오른쪽 패널의 Sessions 탭: Claude Code·Codex·Antigravity 세션 목록과 바로 열기(실행 중이면 이동)</td>
</tr>
<tr>
<td nowrap><img src="docs/icons/context-board.svg" width="16" height="16" alt=""> <a href="mods/context-board/README.md">context-board</a></td>
<td>요청할 때 세션을 요약해 두고, 기다리는 세션과 열려 있는 세션을 한 화면에 보여 주는 맥락 보드 팝업</td>
</tr>
<tr>
<td nowrap><img src="docs/icons/pr-preview.svg" width="16" height="16" alt=""> <a href="mods/pr-preview/README.md">pr-preview</a></td>
<td>오른쪽 패널의 PR 탭: 브랜치의 PR 본문 초안(AI)과 변경 파일 목록을 보여 주고, 파일을 누르면 왼쪽 탭에 diff를 엽니다(커밋하지 않은 변경 포함)</td>
</tr>
<tr>
<td nowrap><img src="docs/icons/system-notify.svg" width="16" height="16" alt=""> <a href="mods/system-notify/README.md">system-notify</a></td>
<td>Herdr의 macOS 알림 확장</td>
</tr>
<tr>
<td nowrap><img src="docs/icons/herdr-resume.svg" width="16" height="16" alt=""> <a href="extensions/herdr-resume/README.md">herdr-resume</a></td>
<td>재부팅 뒤 Claude Code·Codex·Antigravity 세션을 같은 세션과 플래그로 다시 실행</td>
</tr>
<tr>
<td nowrap><img src="docs/icons/copy-link.svg" width="16" height="16" alt=""> <a href="mods/copy-link/README.md">copy-link</a></td>
<td>터미널에 출력된 커스텀 복사 링크(<code>copy.invalid</code>)를 Cmd+클릭해 클립보드에 복사</td>
</tr>
<tr>
<td nowrap><img src="docs/icons/ask-selection.svg" width="16" height="16" alt=""> <a href="mods/ask-selection/README.md">ask-selection</a></td>
<td>Claude Code·Antigravity 세션에서 텍스트를 드래그하면 "이 내용으로 질문하기" 버튼을 띄워, 선택한 내용을 인용 형식으로 입력창에 붙여넣기</td>
</tr>
</table>

### 화면·창

<table>
<tr><th>이름</th><th>하는 일</th></tr>
<tr>
<td nowrap><img src="docs/icons/usage-bar.svg" width="16" height="16" alt=""> <a href="mods/mem-bar/README.md">usage-bar</a></td>
<td>메모리 사용량과 Claude Code·Antigravity 사용 한도 표시</td>
</tr>
<tr>
<td nowrap><img src="docs/icons/keep-awake.svg" width="16" height="16" alt=""> <a href="mods/keep-awake/README.md">keep-awake</a></td>
<td>메모리 사용량 오른쪽의 잠자기 방지 버튼(caffeinate·화면 닫힘 유지)</td>
</tr>
<tr>
<td nowrap><a href="mods/space-history/README.md">space-history</a></td>
<td>방문한 탭을 뒤로·앞으로 이동하는 상단 버튼(마우스 옆 버튼·단축키 지원)</td>
</tr>
<tr>
<td nowrap><img src="docs/icons/herdr-window.svg" width="16" height="16" alt=""> <a href="extensions/herdr-window/README.md">herdr-window</a></td>
<td>세션이 분리된 두 번째 Herdr 창 실행 명령</td>
</tr>
<tr>
<td nowrap><a href="extensions/keybindings/README.md">keybindings</a></td>
<td><code>keys.json</code>에서 이 저장소가 정한 단축키만 반영하는 스크립트</td>
</tr>
</table>

## 기존 기능 확장

Herdr에 내장된 mod를 바탕으로 기능을 더한 파생물입니다. 라이선스는 [NOTICE](../../NOTICE)를 참고하세요.

<table>
<tr><th>이름</th><th>하는 일</th><th>원본</th></tr>
<tr>
<td nowrap><a href="mods/hee-sidebar/README.md">hee-sidebar</a></td>
<td>Spaces와 Agents를 합친 사이드바 목록, <code>내 차례</code>·<code>진행 중</code> 바로 가기, 세션 요약 펼쳐 보기</td>
<td>Herdr 내장 <code>sheet-side</code></td>
</tr>
<tr>
<td nowrap><img src="docs/icons/hee-tab-bar.svg" width="16" height="16" alt=""> <a href="mods/hee-tab-bar/README.md">hee-tab-bar</a></td>
<td>터미널 제목을 따라가는 탭 바와 창 제어 버튼</td>
<td>Herdr 내장 <code>sheet-tabs</code></td>
</tr>
</table>

## 설치와 사용

macOS에서 Herdr를 한 번 실행한 뒤, `herdr-app`과 `rsync`를 사용할 수 있는 상태에서 아래 명령을 실행합니다.

```sh
git clone https://github.com/hee-develop/hee-tool-settings.git
cd hee-tool-settings
sh packages/herdr-tools/scripts/hee-herdr-tools.sh install
# 또는 루트 통합 명령:
# sh scripts/hee-tool-settings.sh install --package herdr-tools
```

Herdr를 재시작한 뒤 `herdr-app do layout.switch --name my-main`으로 레이아웃을 적용합니다. 두 번째 창은 `~/.local/bin/herdr-window`로 엽니다.

- 이 저장소는 Herdr와 동기화되지 않습니다. Herdr는 설치된 복사본을 읽으므로, 저장소를 고친 뒤에는 다시 `install`하고 Herdr를 재시작해야 반영됩니다. 설치본과의 차이는 `sh packages/herdr-tools/scripts/hee-herdr-tools.sh status`로 확인합니다.
- 필요한 기능만 설치하려면 `install --only branch-switch,usage-bar`처럼 이름을 고릅니다. `my-main`까지 복사하려면 선택 목록에 `layout`을 넣으세요. 기존 레이아웃을 쓴다면 `usage-bar`·`keep-awake`처럼 화면에 배치하는 mod를 해당 레이아웃에 추가하세요.
- `system-notify`와 함께 설치되는 [알림 헬퍼](extensions/notify-helper/README.md)는 Xcode Command Line Tools가 필요합니다. 헬퍼 빌드를 생략하려면 `--skip-notify`를 붙입니다.
- `usage-bar`를 설치하면 Claude Code 상태줄이 사용량 캐시를 쓰도록 자동으로 패치합니다(기존 스크립트는 백업). 기존 상태줄과 `jq`가 필요하고, 패치하지 않으려면 `--no-patch-statusline`을 붙입니다. [상태줄 패치](extensions/statusline-patch/README.md)
- `herdr-resume`을 설치하면 Claude Code·Codex·Antigravity CLI 설정에 복원 훅을 등록합니다(기존 설정은 백업). `jq`가 필요하고, 등록하지 않으려면 `--no-register-hooks`를 붙입니다. [herdr-resume](extensions/herdr-resume/README.md)
- `keybindings`를 설치하면 `keys.json`에서 `Cmd+[`·`Cmd+]` 등 정해 둔 단축키만 바꿉니다(기존 파일은 백업). `jq`가 필요하고, 바꾸지 않으려면 `--no-patch-keys`를 붙입니다. [keybindings](extensions/keybindings/README.md)
- Antigravity 사용량은 `agy`(Antigravity CLI)가 `PATH` 또는 `~/.local/bin`에 있으면 함께 표시합니다.
- 설치와 패치에서 바뀔 내용을 미리 보려면 `--dry-run`을 붙입니다.

라이선스와 서드파티 출처는 [LICENSE](../../LICENSE) 및 [NOTICE](../../NOTICE)를 참고하세요.
