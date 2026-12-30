# mem-bar

메모리 사용량과 Claude Code·Antigravity·Codex 사용량/한도를 보여 주는 얇은 상태 바입니다.

## 무엇을 하나

- 레이아웃의 30px 높이 `membar` 블록으로 뜹니다(창 드래그 영역). 내용은 오른쪽 정렬입니다.
- 왼쪽부터 AI 사용량 묶음(`Gemini` · `Claude` + 상세 아이콘), 구분선, 메모리 순서로 배치합니다.
- Antigravity 사용 한도(보라 게이지): 상단 바에는 `agy usage --json` 중 `Gemini` 주간 사용률과 남은 시간만 표시합니다(`Claude/GPT` 그룹은 상세 팝업에서 확인). 네트워크 호출이라 60초마다 갱신합니다. `agy`가 설치돼 있지 않거나 로그인하지 않았으면 이 묶음을 바로 숨기고, 그 밖의 일시 실패는 10분까지 마지막 값을 유지합니다.
- Claude Code 사용 한도(파란 게이지): `Claude` 라벨 뒤에 주간 사용률(%)과 남은 시간(`42m`, `2h 40m`, `5d 7h` 형식). 5시간 창은 표시하지 않습니다. 사용률이 90% 이상이면 게이지와 숫자가 빨간색, 한도 초기화 시각이 지났으면 `--`로 표시합니다.
- AI 사용량 상세 아이콘(`usage.svg`): 클릭하면 Claude Code(다중 계정) · Antigravity(Gemini · Claude/GPT) · Codex의 5시간/7일 한도와 오늘/최근 7일 활동·토큰 통계를 한 팝업으로 보여 줍니다.
- 메모리(주황 게이지): 활동 모니터의 "사용된 메모리"와 같은 방식(앱 메모리에서 purgeable을 뺀 값 + wired + compressed)으로 `RAM` 라벨, 게이지, `사용 GB (%)`, 메모리 압력 점과 `normal`·`warning`·`critical` 글자를 보여 줍니다. 압력이 `warning`·`critical`이면 `RAM` 글자도 주황으로 바뀌고, 호버하면 사용/전체 용량, 앱·와이어드·압축 내역, 메모리 압력을 툴팁으로 보여 줍니다.
- 5초마다 갱신합니다. 메모리는 `sysctl`과 `vm_stat`을 실행해 읽고, 사용량은 `~/.claude/state/rate-limits.json`을 읽습니다. 한쪽을 읽지 못하면 그쪽만 숨깁니다.

## 조작

- **사용량 아이콘 클릭**: 아이콘 바로 아래에 AI 사용량 상세 말풍선 툴팁을 엽니다(`mem-bar.usage` 명령 지원).
  - Claude Code: `~/.claude/state/rate-limits-by-account/`의 계정별 5시간·7일 한도 + 오늘·7일 세션/토큰 통계 (각 설정 폴더의 `.claude.json`에서 `oauthAccount`가 없으면 로그아웃으로 간주해 제외하고, 로그인된 계정이 하나도 없으면 Claude Code 섹션과 상단 바 Claude 게이지를 숨깁니다)
  - Antigravity: `Gemini` · `Claude/GPT` 그룹별 5시간·7일 한도 + 오늘·7일 대화/토큰 통계
  - Codex: `codex app-server`로 조회한 5시간·7일 한도 + 오늘·7일 스레드/토큰 통계
  - `R` 또는 `Enter` / `새로고침` 클릭: 전체 다시 조회, `Esc` 또는 바깥 클릭: 닫기
- **사용량 영역 우클릭**: 간단한 새로고침 팝업이 뜹니다(`계정`, `갱신 N초 전`, `새로고침`).

## 구조

같은 mod가 `props.menu: true`(우클릭 메뉴, `menu.js`)와 `props.usage: true`(AI 사용량 상세 팝업, `usage-popup.js`)로 자기 자신을 팝업으로 엽니다. 팝업 인스턴스는 바 전용 폴링을 하지 않고 1초 tick만 돌며, 닫을 때 tick을 취소합니다.

## 원본

herdr 내장 mod의 복제본이 아니라 이 저장소에서 새로 작성한 mod입니다.

## 의존

- macOS의 `sysctl`, `vm_stat`, `python3`.
- Claude 사용량 값: Claude Code 상태줄 스크립트(`~/.claude/settings.json`의 `statusLine.command`)가 렌더링할 때마다 남기는 `~/.claude/state/rate-limits.json` 및 `~/.claude/state/rate-limits-by-account/*.json` 캐시, 로컬 `stats-cache.json` 및 최근 세션 JSONL.
- Antigravity 사용량 값: `agy usage --json` (`PATH` 또는 `~/.local/bin`), `~/.gemini/antigravity-cli/conversation_summaries.db` 및 최근 7일 `transcript.jsonl`.
- Codex 사용량 값: `codex app-server --stdio` (`account/rateLimits/read`), `~/.codex/state_5.sqlite`.
