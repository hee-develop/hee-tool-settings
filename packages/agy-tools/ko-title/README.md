# ko-title

Antigravity CLI(`agy`)의 대화 제목을 한국어로 바꾸는 Stop 훅입니다. 바뀐 제목은 [`title`](../title/README.md)이 읽어 터미널 탭에도 표시합니다.

## 동작 방식

1. 턴이 끝나면 훅은 바로 `{}`를 출력하고, 나머지는 백그라운드에서 처리합니다.
2. `agy`가 자동으로 붙인 제목에 한글이 있으면 그대로 둡니다.
3. 한글이 없으면 대화 요약(없으면 마지막 입력)의 앞 300자와 기존 제목을 `agy -p`(`gemini-helium-low`)에 보내 한국어 제목을 만듭니다. 이때 생긴 임시 대화는 지웁니다.
4. 제목을 만드는 동안 사용자가 이름을 바꿨으면 그 이름을 유지합니다.

제목을 정한 대화는 `~/.gemini/antigravity-cli/cache/ko-title/<conversation_id>`에 기록하고 다시 처리하지 않습니다. 제목 생성은 대화마다 최대 3번 시도합니다. 시도 횟수는 같은 폴더의 `<conversation_id>.attempts`에 기록하며, 이 파일을 지우면 다시 시도합니다.

## 제한 사항

- 제목 생성에 모델 호출이 들어가므로 `agy` 사용량을 씁니다.
- 제목 생성이 25초를 넘기면 임시 대화의 ID를 알 수 없어, 그 대화가 목록에 남을 수 있습니다.
- 훅이 처리하기 전에 직접 영어로 지은 제목은 자동 제목과 구분하지 못해 한국어로 바뀝니다.
- `agy`의 내부 API(`ConversationService`)를 쓰므로 `agy` 업데이트 뒤 동작하지 않을 수 있습니다. 실패하면 제목을 바꾸지 않습니다.

## 요구사항

- `python3`
- `~/.local/bin/agy` 또는 `PATH`의 `agy`

## 설치와 되돌리기

```sh
sh packages/agy-tools/scripts/agy-tools.sh install --only ko-title
```

`~/.gemini/antigravity-cli/ko-title.py`를 복사하고 `~/.gemini/config/hooks.json`에 `ko-title` 키를 등록합니다.

되돌리려면 `hooks.json`에서 `ko-title` 키를 지우고 `ko-title.py`를 삭제하세요.
