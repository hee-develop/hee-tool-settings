# keep-awake

Mac이 잠들지 않게 하는 토글 버튼입니다(Amphetamine 같은 용도). 메모리 사용량 바 오른쪽 끝에 붙습니다.

## 무엇을 하나

- 켜면 macOS `caffeinate`를 실행합니다. `-i`(유휴 잠자기 방지)는 항상, `-d`(디스플레이 잠자기 방지)는 "디스플레이 꺼짐 허용"을 켜지 않았을 때만 붙고, 시간 제한이 있으면 `-t <초>`가 붙습니다.
- "화면 닫아도 유지"를 켜면 macOS `pmset -a disablesleep 1`을 함께 적용해 MacBook 화면(덮개)을 닫아도 강제로 잠들지 않게 합니다.
- 꺼져 있으면 흐린 빈 컵, 켜져 있으면 커피색(`#a47148`)의 찬 컵을 보여 주며, 화면 닫힘 잠자기 방지가 켜져 있으면 컵 오른쪽 위에 표시 점이 붙습니다. 남은 시간(`42m`, `2h 40m`, 무기한은 `∞`)과 닫힘 유지 여부는 툴팁과 우클릭 메뉴 머리말에 나옵니다.
- 레이아웃의 50px 폭 `keep-awake` 블록으로 뜹니다(창 드래그 영역이지만 버튼 위에서는 드래그가 시작되지 않습니다).

## 조작

- 왼쪽 클릭: 꺼져 있으면 무기한으로 켜고, 켜져 있으면 끕니다(화면 닫힘 잠자기 방지가 켜져 있으면 함께 복구합니다).
- 오른쪽 클릭: 팝업 메뉴가 뜹니다.
  - `1시간`, `2시간`, `4시간`, `무기한`: 그 길이로 (다시) 시작합니다.
  - `디스플레이 꺼짐 허용`: 켜면 화면은 꺼지게 두고 시스템 잠자기만 막습니다(`✓` 표시). 켜져 있는 중에 바꾸면 남은 시간을 이어서 다시 시작합니다.
  - `화면 닫아도 유지`: 켜면 `pmset -a disablesleep 1`을 적용해 덮개를 닫아도 잠들지 않게 합니다(`✓` 표시). 켜져 있는 중에 바꾸면 즉시 적용·해제합니다.
  - `지금 화면 끄기`: `pmset displaysleepnow`로 화면만 바로 끕니다. 잠자기 방지 상태는 그대로이고, 화면이 꺼질 때 잠금 여부는 macOS의 "화면 잠금" 설정을 따릅니다.
  - `잠자기 방지 끄기`: 켜져 있을 때만 보입니다.
- 키: Esc는 닫기, `1`-`4`는 시간 선택지를 바로 고릅니다.

## 화면 닫아도 유지 (권한 및 자동 복구)

`caffeinate`만으로는 MacBook 덮개를 닫을 때 발생하는 하드웨어 잠자기를 막을 수 없어 `pmset -a disablesleep 1`이 필요하며, 이 설정은 관리자 권한을 요구합니다.

- **기본 동작(별도 설정 불필요)**: 켤 때 macOS 관리자 인증 창(Touch ID / 암호)이 한 번 뜹니다. 이때 `disablesleep 1`을 적용하면서 감시 프로세스를 함께 띄우므로, 끌 때·옵션을 해제할 때·시간(`1시간`~`4시간`)이 만료될 때·Herdr를 종료할 때·시스템을 종료할 때 추가 암호 입력 없이 자동으로 `pmset -a disablesleep 0`을 복구합니다.
- **암호 창 없이 쓰기(선택)**: `/etc/sudoers.d/`에 아래처럼 `pmset -a disablesleep 0`/`1`만 비밀번호 없이 허용해 두면 인증 창 없이 즉시 켜고 끌 수 있습니다(`visudo -f /etc/sudoers.d/pmset-disablesleep`).

```text
%admin ALL=(root) NOPASSWD: /usr/bin/pmset -a disablesleep 0, /usr/bin/pmset -a disablesleep 1
```

- **비정상 종료 대비**: `pmset -g`에서 `SleepDisabled 1`이 남아 있는 경우(`caffeinate` 없이 시스템 설정만 켜져 있는 상태)에도 버튼이 켜짐 상태로 표시되며, 클릭하거나 "잠자기 방지 끄기"로 복구할 수 있습니다.
- **주의**: 화면 닫힘 잠자기 방지가 켜진 상태로 MacBook을 닫아 가방에 넣으면 발열과 배터리 소모가 발생할 수 있습니다. 사용이 끝나면 끄거나 시간 제한(`1시간`~`4시간`)을 사용하세요.

## 구조

- 상태는 `~/.local/state/hee-herdr-tools/keep-awake` 파일 한 줄(`caffeinate pid`, 끝나는 시각, 디스플레이 허용 여부, 묶인 Herdr pid, 화면 닫힘 유지 여부)이며, 화면 닫힘 감시 프로세스 pid는 같은 경로의 `.lid` 파일에 둡니다. 두 창(별개 Herdr 프로세스)이 같은 파일을 읽으므로 어느 창에서 켜도 양쪽 버튼이 같은 상태를 보여 줍니다.
- 바 인스턴스가 5초마다 상태 파일, 그 pid가 아직 `caffeinate`인지, 그리고 `pmset -g`의 `SleepDisabled` 상태를 확인해 갱신합니다. 툴팁의 남은 시간도 이때 다시 계산됩니다.
- 시작할 때 부모 프로세스를 거슬러 올라가 Herdr 앱을 찾으면 `caffeinate -w <pid>`로 묶습니다. Herdr를 종료하면 `caffeinate`가 끝나고, 감시 프로세스가 이를 감지해 `disablesleep 0`도 함께 복구합니다.
- 재시작(시간 변경·디스플레이 옵션 변경) 시에는 새 `caffeinate`를 먼저 띄우고 상태 파일을 원자적으로 교체한 뒤 이전 `caffeinate`를 끄므로 감시 프로세스가 끊기지 않고 재인증 없이 이어집니다.
- 같은 mod가 `props.menu: true`로 자기 자신을 팝업으로 열어 `menu.js`의 화면을 그립니다. 팝업은 폴링을 하지 않고 1초 tick만 돌며, 선택은 `shared("keep-awake.request")`로 바 인스턴스에 넘깁니다. 옵션 기본값은 `shared("keep-awake.allowDisplaySleep")`, `shared("keep-awake.preventLidSleep")`에 둡니다.

## 원본

herdr 내장 mod의 복제본이 아니라 이 저장소에서 새로 작성한 mod입니다.

## 의존

- macOS의 `/usr/bin/caffeinate`, `/usr/bin/pmset`, `/usr/bin/osascript`, `/usr/bin/sudo`, `/bin/ps`.
