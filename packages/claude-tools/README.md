# claude-tools

Claude Code용 커스텀 상태줄(`statusline`) 스크립트 모음입니다.

## 구성

| 이름 | 하는 일 | 문서 |
| --- | --- | --- |
| `statusline` | 프로젝트명, 모델, effort, 컨텍스트 사용량, 5시간 사용 한도, Git 브랜치, 세션 ID, 선택적 heka 건강 경보를 배지로 표시하고 `rate-limits.json` 캐시를 기록 | [statusline/README.md](statusline/README.md) |

## 설치·상태 확인·역복사

### 패키지 직접 실행

```sh
# 상태 확인 (차이 있으면 종료코드 1)
sh packages/claude-tools/scripts/claude-tools.sh status

# 설치 (~/.claude/statusline-command.sh 복사 및 settings.json 자동 등록)
sh packages/claude-tools/scripts/claude-tools.sh install

# 항목 지정 / 미리보기 / settings.json 등록 생략
sh packages/claude-tools/scripts/claude-tools.sh install --only statusline
sh packages/claude-tools/scripts/claude-tools.sh install --dry-run
sh packages/claude-tools/scripts/claude-tools.sh install --no-register-settings

# 홈에 수정된 설치본을 저장소로 역복사
sh packages/claude-tools/scripts/claude-tools.sh capture
sh packages/claude-tools/scripts/claude-tools.sh capture --dry-run
sh packages/claude-tools/scripts/claude-tools.sh capture --force
```

### 루트 통합 명령

```sh
sh scripts/hee-tool-settings.sh status --package claude-tools
sh scripts/hee-tool-settings.sh install --package claude-tools
sh scripts/hee-tool-settings.sh capture --package claude-tools
```

대상 루트는 `HEE_CLAUDE_TOOLS_HOME` 또는 `HEE_TOOL_SETTINGS_HOME`(기본 `$HOME`)으로 바꿀 수 있습니다.

## `settings.json` 자동 등록과 백업

- `install`은 `~/.claude/settings.json`의 `.statusLine`에 `type: "command"`, `command: "bash ~/.claude/statusline-command.sh"`를 등록합니다(`--no-register-settings`로 생략 가능).
- 기존 `statusline-command.sh`, `settings.json`을 덮어쓸 때는 `~/.local/state/hee-tool-settings/claude-tools/backup/<타임스탬프>/`에 원본을 백업합니다.
- 이미 이 스크립트를 가리키면(`bash ` 유무, `~`·`$HOME`·절대경로 표기 모두 인정) `settings.json`을 다시 쓰지 않고 백업도 만들지 않습니다.
- `statusLine`의 다른 하위 키(`refreshInterval`, `padding` 등)와 다른 최상위 키는 그대로 보존합니다.
- `settings.json`이 심볼릭 링크면 링크를 유지하고 가리키는 실제 파일에 씁니다.
- JSON 객체로 읽을 수 없으면 고치지 않고 종료코드 2로 끝납니다. `install`은 경고만 하고 파일 설치를 마칩니다.
- 설정 등록만 따로 확인하거나 적용하려면 `register-settings.sh`를 직접 실행합니다:

```sh
sh packages/claude-tools/scripts/register-settings.sh --check
sh packages/claude-tools/scripts/register-settings.sh --dry-run
sh packages/claude-tools/scripts/register-settings.sh
```

## herdr-tools와의 관계

`herdr-tools`의 [상태줄 패치](../herdr-tools/extensions/statusline-patch/README.md)도 같은 파일을 대상으로 합니다. 이 패키지의 스크립트에는 패치가 넣는 `account` 캐시 블록이 이미 있으므로, 어느 쪽을 먼저 설치해도 서로 되돌리지 않습니다. 루트 통합 `install`은 `claude-tools`를 먼저 실행합니다.

`capture`는 설치본을 그대로 공개 저장소로 가져옵니다. 커밋 전에 `sh dev/scan-private.sh`로 점검합니다.

라이선스와 서드파티 출처는 [LICENSE](../../LICENSE) 및 [NOTICE](../../NOTICE)를 참고하세요.
