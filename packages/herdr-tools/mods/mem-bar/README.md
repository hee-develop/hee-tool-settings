# mem-bar

메모리 사용량과 Claude Code·Antigravity 사용 한도를 보여 주는 얇은 상태 바입니다.

## 무엇을 하나

- 레이아웃의 30px 높이 `membar` 블록으로 뜹니다(창 드래그 영역). 내용은 오른쪽 정렬입니다.
- 왼쪽부터 Antigravity, Claude, 메모리 순서이고 표시되는 묶음 사이에 구분선을 넣습니다.
- Antigravity 사용 한도(보라 게이지): `agy usage --json`의 그룹별(`AG Gemini` · `AG Claude/GPT`) 주간 사용률과 남은 시간. 그룹 사이는 중간점(`·`)으로 나눕니다. 남은 비율을 사용률로 바꿔 보여 주고, 아직 쓰지 않아 창이 시작되지 않은 그룹은 남은 시간을 비웁니다. 네트워크 호출이라 60초마다 갱신합니다. `agy`가 설치돼 있지 않거나 로그인하지 않았으면 이 묶음을 바로 숨기고, 그 밖의 일시 실패는 10분까지 마지막 값을 유지합니다.
- Claude Code 사용 한도(파란 게이지): `Claude` 라벨 뒤에 주간 사용률(%)과 남은 시간(`42m`, `2h 40m`, `5d 7h` 형식). 5시간 창은 표시하지 않습니다. 사용률이 90% 이상이면 게이지와 숫자가 빨간색, 한도 초기화 시각이 지났으면 `--`로 표시합니다.
- 메모리(주황 게이지): 활동 모니터의 "사용된 메모리"와 같은 방식(앱 메모리에서 purgeable을 뺀 값 + wired + compressed)으로 `RAM` 라벨, 게이지, `사용 GB (%)`, 메모리 압력 점과 `normal`·`warning`·`critical` 글자를 보여 줍니다. 압력이 `warning`·`critical`이면 `RAM` 글자도 주황으로 바뀌고, 호버하면 사용/전체 용량, 앱·와이어드·압축 내역, 메모리 압력을 툴팁으로 보여 줍니다.
- 5초마다 갱신합니다. 메모리는 `sysctl`과 `vm_stat`을 실행해 읽고, 사용량은 `~/.claude/state/rate-limits.json`을 읽습니다. 한쪽을 읽지 못하면 그쪽만 숨깁니다.

## 조작

사용량 영역을 우클릭하면 팝업이 뜹니다.

- 사용량이 어느 계정의 값인지(없으면 `계정 정보 없음`)
- `새로고침` 항목과 캐시를 마지막으로 갱신한 뒤 경과 시간(`갱신 N초 전`, 1초마다 올라감)
- Enter 또는 클릭: 새로고침, Esc: 닫기

새로고침은 바 인스턴스가 `shared("mem-bar.refresh")` 신호를 받아 메모리와 캐시를 즉시 다시 읽는 것입니다.

## 구조

같은 mod가 `props.menu: true`로 자기 자신을 팝업으로 열어 `menu.js`의 화면을 그립니다. 팝업 인스턴스는 바 전용 폴링을 하지 않고 1초 tick만 돌며, 닫을 때 tick을 취소합니다. 바와 팝업은 서로 다른 인스턴스입니다.

## 원본

herdr 내장 mod의 복제본이 아니라 이 저장소에서 새로 작성한 mod입니다.

## 의존

- macOS의 `sysctl`, `vm_stat`.
- Claude 사용량 값: Claude Code 상태줄 스크립트(`~/.claude/settings.json`의 `statusLine.command`)가 렌더링할 때마다 남기는 `~/.claude/state/rate-limits.json` 캐시. 상태줄이 갱신되지 않으면 값도 갱신되지 않습니다.
- 이 캐시와 계정(`account`) 기록은 설치 때 [상태줄 패치](../../extensions/statusline-patch/README.md)가 자동으로 넣습니다(`--no-patch-statusline`으로 끔). 캐시에 계정이 없으면 `계정 정보 없음`이 표시됩니다.
- Antigravity 사용량 값: `agy usage --json` (`PATH` 또는 `~/.local/bin`).
