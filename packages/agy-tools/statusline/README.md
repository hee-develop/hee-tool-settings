# statusline

Antigravity CLI(`agy`) 하단 상태줄에 Git 브랜치, 모델+effort, 컨텍스트 사용량, 캐시 히트율, 5시간 쿼터를 Catppuccin 파스텔 배지로 표시하는 스크립트입니다.

## 전제와 동작

- `settings.json`의 `statusLine.stack_with_default: true` 설정을 유지한 채 동작합니다.
- `terminal_width`(없으면 `COLUMNS`, 기본값 `80`)를 기준으로 배지 너비 합이 넘치면 자동으로 다음 줄로 줄바꿈합니다.

## 표시 배지

| 순서 | 항목 | 표시 내용 | 데이터 출처 |
| --- | --- | --- | --- |
| 0 | heka 건강 경보 (선택) | `heka ✗ <요약>` (최대 28자, `heka 점검 필요: ` 접두어·쉼표 뒤 제외) | `${HEKA_VAULT:-$HOME/heka-vault}/store/health.line` (파일이 비어 있지 않을 때만 표시) |
| 1 | Git 브랜치 | 브랜치명 (`HEAD`는 생략) | `.vcs.branch`, 없으면 `.git/HEAD` 직접 조회 (reftable 등 특수 형식일 때만 `git -C <cwd> rev-parse --abbrev-ref HEAD` 폴백) |
| 2 | 모델 + effort | `<모델명> <effort>` (괄호 표기 제거, 강도가 높을수록 진한 파랑, effort가 없으면 모델명만 밝은 회색) | `.model.display_name`, `.effort.level` (없으면 `.model.effort` 또는 모델명 끝 괄호의 effort) |
| 3 | 컨텍스트 사용량 | `<퍼센트>% @ <크기>` (예: `200000` -> `200K`, `1048576` -> `1M`) | `.context_window.used_percentage`, `.context_window.context_window_size` |
| 4 | 캐시 히트율 | `<마지막 요청>% / <세션 누적>% hit` (마지막 요청 값이 없으면 `-`, 누적 값이 없으면 앞의 값만) | `.context_window.current_usage`, `.transcript_path` 파일의 `input_tokens`·`cache_read_tokens` |
| 5 | 5시간 쿼터 | `<사용률>% / ~<남은시간>` (`86400`초 이상은 `d`/`h`, 미만은 `m`) | `.quota` (`disabled` 제외, `-5h`/`_5h` 버킷 우선, `.model.display_name`에 따라 `gemini` -> `gemini-*`, `claude` -> `claude-*` 또는 `3p-*`, 기타 모델 -> `3p-*` 매칭 후 최저 잔여 비율 버킷 선택) |

### 캐시 히트율

- `캐시에서 읽은 토큰 / (캐시에서 읽은 토큰 + 캐시에 쓴 토큰 + 입력 토큰)`으로 계산합니다. `input_tokens`는 캐시에서 읽은 토큰을 뺀 값입니다.
- 기록 파일에는 캐시에 쓴 토큰이 따로 없어, 세션 누적의 분모에는 입력 토큰과 캐시에서 읽은 토큰만 들어갑니다.
- 기록 파일의 추가된 부분만 읽고, 읽은 위치와 요청별 토큰 수를 `~/.gemini/antigravity-cli/cache/statusline-hit/<conversation_id>.txt`에 저장합니다. 30일 동안 갱신되지 않은 파일은 새 대화를 처음 표시할 때 지웁니다.

## 요구사항

- `bash`
- `jq` (`JQ_BIN` 환경변수 또는 `PATH` 내 `jq`, `/usr/bin/jq` — 단일 호출과 bash 내장 연산으로 처리)
- `git` (선택: JSON에 `vcs.branch`가 없고 `.git/HEAD` 직접 조회가 불가능할 때 폴백)

## 설치와 되돌리기

패키지 루트에서 `statusline`만 설치합니다.

```sh
sh packages/agy-tools/scripts/agy-tools.sh install --only statusline
```

실행하면 `~/.gemini/antigravity-cli/statusline.sh`를 복사하고 `~/.gemini/antigravity-cli/settings.json`의 `.statusLine`을 등록합니다. 기존 파일이 있으면 `~/.local/state/hee-tool-settings/agy-tools/backup/<타임스탬프>/`에 백업됩니다.

되돌리려면 백업 디렉터리에서 `settings.json`과 `statusline.sh`를 복원하거나, `~/.gemini/antigravity-cli/settings.json`에서 `.statusLine` 키를 제거하세요.
