# keybindings

Herdr의 `keys.json`에서 이 저장소가 정한 단축키만 고치는 스크립트입니다. `keys.json` 전체는 관리하지 않으며, 목록에 없는 키는 그대로 둡니다.

## 관리하는 단축키

목록은 `keybindings.json`에 있고, `keys.json`과 같은 구조(섹션 → 키 → 동작)로 씁니다.

| 키 | 동작 |
|---|---|
| `Cmd+[` / `Cmd+]` | 이전·다음에 보던 탭으로 이동([space-history](../../mods/space-history/README.md)) |
| `Cmd+Ctrl+[` / `Cmd+Ctrl+]` | 이전·다음 에이전트로 이동(Herdr 기본값은 `Cmd+[`·`Cmd+]`) |

## 사용

일괄 설치 `sh packages/herdr-tools/scripts/hee-herdr-tools.sh install`에 포함됩니다. 단축키만 반영하려면 `install --only keybindings`, 빼려면 `--no-patch-keys`를 씁니다.

직접 실행할 수도 있습니다. `jq`가 필요합니다.

```sh
sh packages/herdr-tools/extensions/keybindings/patch-keys.sh            # 적용
sh packages/herdr-tools/extensions/keybindings/patch-keys.sh --dry-run  # 바뀔 내용만 출력
sh packages/herdr-tools/extensions/keybindings/patch-keys.sh --check    # 반영 여부 확인(필요하면 종료코드 1)
```

- 메인 홈과 두 번째 홈(`~/.config/herdr-app-2`)의 `keys.json`을 고칩니다. 파일이 없으면 만들지 않고 건너뜁니다.
- 목록의 키에 다른 동작이 연결돼 있으면 덮어씁니다. 이전 값은 화면에 출력하고, 원본은 `~/.local/state/hee-herdr-tools/backup/<타임스탬프>/keys/`에 백업합니다.
- 저장하면 바로 적용되므로 Herdr를 재시작하지 않아도 됩니다.
- `status`는 목록의 키만 비교합니다. `capture`는 `keys.json`을 가져오지 않으므로, 단축키를 바꾸려면 `keybindings.json`을 고칩니다.
- 목록에서 키를 지워도 `keys.json`에서는 지워지지 않습니다.
- Herdr는 한 번이라도 고친 `keys.json`에 새 기본 단축키를 넣지 않습니다. 업데이트로 추가된 기본 단축키는 직접 넣습니다.

## 되돌리기

백업한 `keys.json`을 복원합니다.
