# statusline

Claude Code 하단 상태줄에 프로젝트명, 모델, effort, 컨텍스트 사용량, 5시간 사용 한도, Git 브랜치, 세션 ID를 배지로 표시하는 스크립트입니다.

## 전제와 동작

- `settings.json`의 `statusLine.command`가 `bash ~/.claude/statusline-command.sh`일 때 Claude Code가 JSON을 stdin으로 넘겨 실행합니다.
- `COLUMNS`(기본값 `80`)를 기준으로 배지 너비 합이 넘치면 다음 줄로 줄바꿈합니다.
- 입력에 `rate_limits`가 있으면 `~/.claude/state/rate-limits.json`에 `updated_at`·`account`와 함께 캐시를 씁니다. `herdr-tools`의 `mem-bar`(usage-bar)가 이 캐시를 읽습니다.

## 표시 배지

왼쪽부터 순서대로 표시하며, 값이 없는 배지는 생략합니다.

| 순서 | 항목 | 표시 내용 | 데이터 출처 |
| --- | --- | --- | --- |
| 1 | 설정 폴더 표시 | `CUSTOMED` | `CLAUDE_CONFIG_DIR`이 `$HOME/.claude`와 다를 때 |
| 2 | heka 건강 경보 (선택) | `heka ✗ <요약>` (최대 28자, `heka 점검 필요: ` 접두어·쉼표 뒤 제외) | `${HEKA_VAULT:-$HOME/heka-vault}/store/health.line` (파일이 비어 있지 않을 때만) |
| 3 | 프로젝트명 | 작업 폴더 basename | `.workspace.current_dir` |
| 4 | 모델 | 모델명 (괄호 표기 제거) | `.model.display_name` |
| 5 | effort | `low`, `medium`, `high`, `xhigh`, `max` (강도가 높을수록 진한 빨강) | `.effort.level` |
| 6 | 컨텍스트 사용량 | `<퍼센트>%(<크기>)` (예: `200000` -> `200K`, `1000000` -> `1M`) | `.context_window.used_percentage`, `.context_window.context_window_size` |
| 7 | 5시간 사용 한도 | `<사용률>%(<남은 분>m)` | `.rate_limits.five_hour.used_percentage`, `.rate_limits.five_hour.resets_at` |
| 8 | Git 브랜치 | 브랜치명 (`HEAD`는 생략) | `git -C <작업 폴더> rev-parse --abbrev-ref HEAD` |
| 9 | 세션 ID | 앞 8자리 + OSC 8 링크 (`https://copy.invalid/session/<URI 인코딩된 ID>`) | `.session_id` |

세션 ID 배지를 Cmd+클릭해 전체 ID를 복사하려면 Herdr의 [copy-link mod](../../herdr-tools/mods/copy-link/README.md)가 필요합니다.

## 개인정보

`rate-limits.json` 캐시에는 로그인한 계정의 이메일이 `account`로 로컬에 기록됩니다. `${CLAUDE_CONFIG_DIR:-$HOME}/.claude.json`에서 읽으며, 읽지 못하면 null입니다. 이 파일은 저장소에 넣지 않습니다.

## 요구사항

- `bash`
- `jq`
- `bc` (컨텍스트 크기의 `K`/`M` 표기)
- `git` (브랜치 조회)

## 설치와 되돌리기

패키지 루트에서 설치합니다.

```sh
sh packages/claude-tools/scripts/claude-tools.sh install --only statusline
```

실행하면 `~/.claude/statusline-command.sh`를 복사하고 `~/.claude/settings.json`의 `.statusLine`을 등록합니다. 기존 파일이 있으면 `~/.local/state/hee-tool-settings/claude-tools/backup/<타임스탬프>/`에 백업됩니다.

되돌리려면 백업 디렉터리에서 `settings.json`과 `statusline-command.sh`를 복원하거나, `~/.claude/settings.json`에서 `.statusLine` 키를 제거하세요.
