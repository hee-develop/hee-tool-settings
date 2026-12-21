# hee-tab-bar

탭 바입니다. Herdr 0.1.19의 새 탭 디자인(`sheet-tabs`)을 따르고, 에이전트가 보고하는 터미널 제목을 탭 이름으로 보여 주며, 옆 패널 버튼과 창 버튼을 함께 그립니다.

## 무엇을 하나

- 레이아웃의 `tabs` 블록(높이 40px)으로 뜹니다. 활성 space의 탭을 보여 줍니다.
- 활성 탭은 위쪽만 둥근 35px 탭으로, 아래 시트(터미널 영역)와 같은 색으로 이어지고 양옆에 곡선(`foot-left.svg`, `foot-right.svg`)이 붙습니다. 전체화면 프로그램이 배경을 칠하면 활성 탭도 그 색을 따르고 글자는 검정·흰색 중 잘 읽히는 쪽을 씁니다(`logic.js`의 `inkOn`, `mix`). 비활성 탭은 배경 없이 흐린 글자입니다.
- 이름 붙이지 않은 탭은 에이전트가 보고한 제목(예: Claude Code의 세션 이름)을 이름으로 씁니다. 경로, `user@host`, 프로그램 이름 같은 제목은 건너뛰고, 직접 이름 붙인 탭은 그대로 둡니다. 줌된 탭은 이름 뒤에 줌 해제 아이콘이 붙습니다.
- 탭마다 프로그램 아이콘, 작업 중 회전 아이콘, Needs you/Done 점을 보여 줍니다. 활성 탭에는 닫기 버튼이 있습니다.
- 오른쪽에 `Files`, `Changes`, `Git`, `Sessions`, `Context`, `PR` 옆 패널 토글 버튼(레이아웃의 `panel-body`에 있는 패널만 표시. `Files`와 `Changes`는 `shared("workspace.panels")`에도 있어야 하며, `my-main`은 두 패널을 넣지 않아 `Git`, `Sessions`, `Context`, `PR`만 표시)과 창 버튼(최소화, 최대화, 닫기)이 있습니다. 옆 패널 선택은 space별로 기억합니다.
- `+`(새 탭) 버튼은 탭 바로 뒤에 오고, 패널 버튼과 창 버튼은 오른쪽 끝에 있습니다. 창이 좁으면 패널 버튼이 아이콘만 남거나 숨고(compact), 탭·버튼 여백이 줄어듭니다.
- 사이드바가 숨겨지면 사이드바 다시 열기 버튼을 보이고 `sheet-left-margin`을 켭니다. Settings › Look › Sidebar button(레일/숨김) 전환도 처리합니다(`sidebar.js`).
- macOS 신호등 버튼 때문에 사이드바 폭에 맞춰 왼쪽 여백을 계산합니다.

## 조작

- 탭 클릭: 선택. 두 번 클릭: 이름 변경. 끌어서 순서 이동. 우클릭: 탭 메뉴. 탭 목록 위에서 휠: 탭 목록만 가로 스크롤(탭은 바뀌지 않음). 세로 휠도 가로로 스크롤되고, 트랙패드 가로 스와이프도 됩니다.
- 활성 탭이 바뀌거나(space 전환 포함), 탭 영역 폭·앞쪽 탭 폭이 바뀌어 활성 탭이 스크롤 밖으로 밀려나면 그 탭이 보이도록 자동으로 스크롤합니다. 이미 보이는 탭이면 스크롤하지 않습니다. 휠로 직접 스크롤한 위치는 이런 변화가 있기 전까지 그대로 둡니다.
- herdr의 스크롤 영역은 코드에서 픽셀 위치를 정할 수 없어서(`ScrollHandle`은 `scroll_to_item`만 지원), 스크롤 위치는 이 mod가 직접 계산합니다(`logic.js`의 `wheelAmount`, `clampScroll`, `tabSpans`, `revealScroll`).
- `+`: 새 탭 메뉴.

## 원본

herdr 내장 `sheet-tabs` mod(0.1.20)를 바탕으로 수정한 파생물입니다(Apache License 2.0, 루트의 `NOTICE` 참고). `sidebar.js`와 foot SVG는 `sheet-tabs`에서 그대로 가져왔습니다. 터미널 제목 추적, `Git`·`Sessions`·`Context`·`PR` 버튼, 휠 가로 스크롤이 이 저장소에서 바꾼 부분입니다.

## 의존

- 레이아웃의 `panel`, `panel-body`, `sidebar`, `sheet-left-margin` 블록 id를 읽고 `layout.show`/`layout.select`로 옆 패널을 조작합니다.
- 아이콘은 herdr 내장 mod(`files`, `changes`, `pane`, `workspace-chrome`, `menu`, `new-menu`)와 이 저장소 `git-graph` mod의 `icons/graph.svg`, `ai-sessions` mod의 `sessions.svg`, `context-board` mod의 `context.svg`를 씁니다. `Git` 버튼 아이콘 경로는 `mods/git-graph/icons/graph.svg`, `Sessions` 버튼은 `mods/ai-sessions/sessions.svg`입니다. `Sessions` 패널은 레이아웃 `panel-body` stack의 `sessions` 블록(`ai-sessions` mod), `Context` 패널은 `context` 블록(`context-board` mod, `props { bare: true, panel: true }`)이고 `Context` 버튼 아이콘 경로는 `mods/context-board/context.svg`입니다. `PR` 패널은 `pr` 블록(`pr-preview` mod, `props { bare: true, panel: true }`)이고 버튼 아이콘 경로는 `mods/pr-preview/pr.svg`입니다.
