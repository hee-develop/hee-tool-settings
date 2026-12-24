# shell-tools

AI 도구(Claude Code, Antigravity CLI)용 zsh alias 모음입니다.

## alias 목록

정의는 [aliases/aliases.zsh](aliases/aliases.zsh)에 있습니다.

| alias | 실행 내용 |
| --- | --- |
| `ㅊ` | `claude` |
| `c` | `claude` |
| `claude-s` | `claude --model sonnet --effort medium` |
| `claude-h` | `claude --model haiku` |
| `ㅁ효` | `agy` (한글 자판 상태에서 `agy`를 친 것) |
| `agy-n` | `command agy --model gemini-4-neon-xhigh` |
| `agy-c` | `command agy --model gemini-4-carbon-high` |
| `agy-h` | `command agy --model gemini-4-hydrogen-medium` |

## 설치·상태 확인·역복사

### 패키지 직접 실행

```sh
# 상태 확인 (차이 있으면 종료코드 1, 오류면 2)
sh packages/shell-tools/scripts/shell-tools.sh status

# 설치 (~/.config/hee-tool-settings/aliases.zsh 복사 및 ~/.zshrc 등록)
sh packages/shell-tools/scripts/shell-tools.sh install

# 미리보기 / .zshrc 등록 생략
sh packages/shell-tools/scripts/shell-tools.sh install --dry-run
sh packages/shell-tools/scripts/shell-tools.sh install --no-register-zshrc

# 홈에 수정된 설치본을 저장소로 역복사
sh packages/shell-tools/scripts/shell-tools.sh capture
sh packages/shell-tools/scripts/shell-tools.sh capture --dry-run
sh packages/shell-tools/scripts/shell-tools.sh capture --force
```

설치한 뒤 현재 셸에 반영하려면 `source ~/.zshrc`를 실행하거나 새 터미널을 엽니다.

### 루트 통합 명령

```sh
sh scripts/hee-tool-settings.sh status --package shell-tools
sh scripts/hee-tool-settings.sh install --package shell-tools
sh scripts/hee-tool-settings.sh capture --package shell-tools
```

대상 루트는 `HEE_SHELL_TOOLS_HOME` 또는 `HEE_TOOL_SETTINGS_HOME`(기본 `$HOME`)으로 바꿀 수 있습니다.

## `.zshrc` 등록과 백업

- `install`은 `~/.zshrc` 끝에 식별용 주석과 아래 줄을 추가합니다. 이미 있으면 다시 넣지 않고, `.zshrc`가 없으면 만듭니다.

```sh
[ -f "$HOME/.config/hee-tool-settings/aliases.zsh" ] && source "$HOME/.config/hee-tool-settings/aliases.zsh"
```

- `.zshrc`에서 저장소의 alias 줄과 완전히 같은 줄은 제거합니다. 다른 줄은 그대로 둡니다.
- 이름은 같은데 줄이 다른 alias는 지우지 않고 경고합니다. source 줄보다 위에 있으면 저장소 정의가, 아래에 있으면 `.zshrc` 정의가 적용됩니다. `status`는 이런 줄이 남아 있으면 차이로 보고합니다.
- 기존 `aliases.zsh`, `.zshrc`를 바꿀 때는 `~/.local/state/hee-tool-settings/shell-tools/backup/<타임스탬프>/`에 원본을 백업합니다(`.zshrc`의 백업 이름은 `zshrc`).
- `.zshrc`가 심볼릭 링크면 링크를 유지하고 가리키는 실제 파일에 씁니다. 파일 권한도 유지합니다.

`capture`는 설치한 `aliases.zsh`만 가져오고 `.zshrc`는 가져오지 않습니다. 설치본이 그대로 공개 저장소에 들어오므로 커밋 전에 `sh dev/scan-private.sh`로 점검합니다.

라이선스는 [LICENSE](../../LICENSE)를 참고하세요.
