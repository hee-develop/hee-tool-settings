# space-history

방문한 space를 순서대로 기억해 브라우저처럼 뒤로·앞으로 이동합니다. 상단 바 맨 왼쪽, macOS 신호등 바로 옆에 `<` `>` 버튼으로 뜹니다. 전체화면에서는 신호등 자리 없이 왼쪽 끝에 붙습니다.

## 조작

- `<` / `>` 버튼: 이전·다음 space로 이동합니다. 갈 곳이 없으면 흐리게 보이고, 툴팁에 이동할 space 이름이 나옵니다.
- 마우스 옆 버튼(뒤로·앞으로): 창 어디에서 눌러도 같은 동작을 합니다. 터미널 위에서 누르면 터미널 프로그램에도 그대로 전달됩니다.
- 단축키: 이 저장소는 `keys.json`을 관리하지 않으므로 `~/.config/herdr-app/keys.json`의 `global`에 직접 넣습니다. `Cmd+[`·`Cmd+]`에 있던 에이전트 이동은 `Cmd+Ctrl+[`·`Cmd+Ctrl+]`로 옮기는 예입니다. 두 번째 창에서도 쓰려면 그 창의 `keys.json`에도 넣습니다.

```json
"cmd-[": "space-history.back",
"cmd-]": "space-history.forward",
"cmd-ctrl-[": "agent.prev",
"cmd-ctrl-]": "agent.next"
```

## 기록 방식

- space가 바뀔 때만 기록합니다. 같은 space 안의 탭·pane 이동은 세지 않습니다.
- 뒤로 간 상태에서 다른 space로 가면 앞쪽 기록은 버립니다.
- 닫은 space는 기록에서 빠집니다.
- 최근 50개까지 창마다 따로 메모리에만 둡니다. Herdr를 다시 시작하거나 레이아웃을 바꾸면 비워집니다.
- 창이 숨겨져 화면을 그리지 않는 동안 명령으로 바뀐 space는 기록되지 않을 수 있습니다.

## 구조

- `main.js`: 버튼, 마우스·단축키 입력, `space.select` 호출
- `logic.js`: 방문 기록 계산(순수 함수, `tests/space-history.test.js`로 확인)

레이아웃의 136px 폭(신호등 자리 포함) `space-history` 블록에 놓입니다. 단축키는 이 블록이 보이는 레이아웃에서만 동작합니다. 아이콘은 Herdr 내장 `workspace-chrome`의 것을 씁니다.
