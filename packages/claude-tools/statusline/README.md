# statusline

Claude Code 하단 상태줄에 Git 브랜치, 모델, effort, 컨텍스트 사용량, 캐시 히트율, 5시간 사용 한도를 배지로 표시하는 스크립트입니다.

## 전제와 동작

- `settings.json`의 `statusLine.command`가 `bash ~/.claude/statusline-command.sh`일 때 Claude Code가 JSON을 stdin으로 넘겨 실행합니다.
- `COLUMNS`(기본값 `80`)를 기준으로 배지 너비 합이 넘치면 다음 줄로 줄바꿈합니다.
- 입력에 `rate_limits`가 있으면 `~/.claude/state/rate-limits.json`에 `updated_at`·`account`와 함께 캐시를 씁니다. `herdr-tools`의 `mem-bar`(usage-bar)가 이 캐시를 읽습니다.
- 같은 값을 `~/.claude/state/rate-limits-by-account/<설정 폴더 이름>.json`에도 계정별로 씁니다. 쉬던 세션이 옛 값을 다시 보내도 초기화 시각이 더 늦은 값, 같은 구간이면 더 큰 값을 남깁니다.

## 표시 배지

왼쪽부터 순서대로 표시하며, 값이 없는 배지는 생략합니다.

| 순서 | 항목 | 표시 내용 | 데이터 출처 |
| --- | --- | --- | --- |
| 1 | 설정 폴더 표시 | 이메일 ID (`@` 앞부분), 못 읽으면 `CUSTOMED` | `CLAUDE_CONFIG_DIR`이 `$HOME/.claude`와 다를 때 `$CLAUDE_CONFIG_DIR/.claude.json`의 `.oauthAccount.emailAddress` |
| 2 | heka 건강 경보 (선택) | `heka ✗ <요약>` (최대 28자, `heka 점검 필요: ` 접두어·쉼표 뒤 제외) | `${HEKA_VAULT:-$HOME/heka-vault}/store/health.line` (파일이 비어 있지 않을 때만) |
| 3 | Git 브랜치 | 브랜치명 (`HEAD`는 생략) | `git -C <작업 폴더> rev-parse --abbrev-ref HEAD` |
| 4 | 모델 + effort | `<모델명> <effort>` (예: `Opus 5.6 high`, 모델명의 괄호 표기 제거). 배경은 effort 색(`low`, `medium`, `high`, `xhigh`, `max` 순으로 진한 보라), effort가 없으면 모델명만 회색 | `.model.display_name`, `.effort.level` |
| 5 | 컨텍스트 사용량 | `<퍼센트>% @ <크기>` (예: `200000` -> `200K`, `1000000` -> `1M`) | `.context_window.used_percentage`, `.context_window.context_window_size` |
| 6 | 캐시 히트율 | `<마지막 요청>% / <세션 누적>% hit` (마지막 요청 값이 없으면 `-`, 누적 값이 없으면 앞의 값만, 식었을 때 뒤에 `COLD` 추가) | `.context_window.current_usage`, `.transcript_path` 파일의 `message.usage`, `.prompt_cache.warm`, `.prompt_cache.caching_observed` |
| 7 | 5시간 사용 한도 | `<사용률>% / ~<초기화까지 남은 분>m` | `.rate_limits.five_hour.used_percentage`, `.rate_limits.five_hour.resets_at` |

### 색상

Catppuccin 계열 파스텔을 쓰고, 빨강은 heka 경보에만 씁니다.

| 항목 | 배경색 |
| --- | --- |
| 설정 폴더 표시 | 노랑 `#F9E2AF` |
| heka 건강 경보 | 빨강 `#C81E1E` (흰 글씨) |
| Git 브랜치 | 민트 `#94E2D5` |
| 모델 + effort | `low` `#E6DDF8`, `medium` `#D9C8F9`, `high` `#CBA6F7`, `xhigh` `#B07FF0`, `max` `#8548DC` (흰 글씨), effort 없음 `#BAC2DE` |
| 컨텍스트 사용량 | 파랑 `#89B4FA` |
| 캐시 히트율 | 초록 `#A6E3A1` (식었을 때 회색 `#BAC2DE`) |
| 5시간 사용 한도 | 살구 `#FAB387` |

### 캐시 히트율

- `캐시에서 읽은 토큰 / (캐시에서 읽은 토큰 + 캐시에 쓴 토큰 + 캐시되지 않은 입력 토큰)`으로 계산합니다.
- 세션 누적은 메인 대화만 셉니다. 별도 파일에 기록되는 서브에이전트 요청은 포함하지 않습니다.
- 기록 파일은 커질 수 있으므로 추가된 부분만 읽고, 읽은 위치와 요청별 토큰 수를 `~/.claude/state/cache-hit/<세션 ID>.txt`에 저장합니다. 30일 동안 갱신되지 않은 파일은 새 세션을 처음 표시할 때 지웁니다.
- `.prompt_cache.warm`이 `false`(단, `.prompt_cache.caching_observed`가 `false`가 아닐 때)이면 배지 배경을 회색(`#BAC2DE`)으로 바꾸고 끝에 `COLD`를 붙입니다. Claude Code가 `prompt_cache.expires_at` 도달 시 상태줄을 자동 갱신하므로 별도 `refreshInterval` 없이 전환됩니다.

## 개인정보

`rate-limits.json`과 `rate-limits-by-account/*.json` 캐시에는 로그인한 계정의 이메일이 `account`로 로컬에 기록됩니다. `${CLAUDE_CONFIG_DIR:-$HOME}/.claude.json`에서 읽으며, 읽지 못하면 null입니다. 이 파일들은 저장소에 넣지 않습니다.

## 요구사항

- `bash`
- `jq`
- `awk` (캐시 히트율 계산)
- `bc` (컨텍스트 크기의 `K`/`M` 표기)
- `git` (브랜치 조회)

## 설치와 되돌리기

패키지 루트에서 설치합니다.

```sh
sh packages/claude-tools/scripts/claude-tools.sh install --only statusline
```

실행하면 `~/.claude/statusline-command.sh`를 복사하고 `~/.claude/settings.json`의 `.statusLine`을 등록합니다. 기존 파일이 있으면 `~/.local/state/hee-tool-settings/claude-tools/backup/<타임스탬프>/`에 백업됩니다.

되돌리려면 백업 디렉터리에서 `settings.json`과 `statusline-command.sh`를 복원하거나, `~/.claude/settings.json`에서 `.statusLine` 키를 제거하세요.
