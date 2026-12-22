# copy-link

터미널에 출력된 OSC 8 복사 링크(`https://copy.invalid/...`)를 Cmd+클릭했을 때 브라우저를 여는 대신 내용을 macOS 클립보드에 복사하는 링크 핸들러 mod입니다.

## 무엇을 하나

- 화면이 없는 `link_handlers` 전용 mod(`"place": "none"`)입니다.
- `https://copy.invalid/session/<값>` 링크를 클릭하면 `<값>`을 디코딩해 클립보드에 복사하고 `세션 ID 복사됨` 알림을 띄웁니다.
- `https://copy.invalid/text/<값>` 링크를 클릭하면 `<값>`을 디코딩해 클립보드에 복사하고 `클립보드에 복사됨` 알림을 띄웁니다.
- `pbcopy` 실행이 실패하더라도 브라우저가 예약 도메인(`copy.invalid`)을 열지 않도록 `"handled"`를 반환하고 오류 알림을 띄웁니다.
- 그 외의 경로, 잘못된 퍼센트 인코딩, 빈 값, NUL 문자가 포함된 링크는 `"pass"`를 반환해 다른 핸들러나 기본 동작으로 넘깁니다.

## 조작

- 터미널에서 Claude Code·Antigravity CLI 상태줄의 세션 ID 배지 등 `https://copy.invalid/` 링크를 Cmd+클릭합니다.
- 복사 성공 시 토스트 알림이 2초 동안 표시됩니다.

## 구조

- `mod.json`: `"place": "none"`과 `^https://copy\.invalid/` URL 매칭 규칙을 선언합니다.
- `link.js`: Herdr의 `handleLink(click)` 진입점을 내보내고 `exec`·`notify`를 주입합니다.
- `logic.js`: `parseCopyUrl`, `copyCommand`, `runCopyLink` 순수 로직을 담습니다.
- 레이아웃 루트의 `"link_handlers": ["copy-link"]`에 연결해 사용합니다.

## 원본

herdr 내장 mod의 복제본이 아니라 이 저장소에서 새로 작성한 mod입니다.

## 의존

- macOS `/usr/bin/pbcopy` 및 `/bin/sh`.
- 레이아웃 루트(`my-main.json`)의 `"link_handlers"`에 `"copy-link"` 등록.
- 상태줄에서 복사 링크를 출력하려면 [claude-tools 상태줄](../../../claude-tools/statusline/README.md)(`~/.claude/statusline-command.sh`), [agy-tools 상태줄](../../../agy-tools/statusline/README.md)(`~/.gemini/antigravity-cli/statusline.sh`) 등 호출 측에서 OSC 8 하이퍼링크를 감싸야 합니다.
