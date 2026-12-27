# hee-tool-settings

개인 개발 도구 설정·확장을 모아 관리하는 모노레포입니다.

## 패키지 목록

<table>
<tr><th>패키지</th><th>설명</th></tr>
<tr>
<td><a href="packages/claude-tools/README.md"><code>packages/claude-tools</code></a></td>
<td>Claude Code 커스텀 상태줄(<code>statusline-command.sh</code>) 스크립트 및 설정 관리</td>
</tr>
<tr>
<td><a href="packages/herdr-tools/README.md"><code>packages/herdr-tools</code></a></td>
<td>macOS용 Herdr 개인 mod·확장·레이아웃 모음</td>
</tr>
<tr>
<td><a href="packages/agy-tools/README.md"><code>packages/agy-tools</code></a></td>
<td>Antigravity CLI(<code>agy</code>) 커스텀 상태줄(<code>statusline.sh</code>)과 탭 제목(<code>title.sh</code>), 한국어 대화 제목 훅(<code>ko-title.py</code>) 스크립트 및 설정 관리</td>
</tr>
<tr>
<td><a href="packages/shell-tools/README.md"><code>packages/shell-tools</code></a></td>
<td>Claude Code·Antigravity CLI용 zsh alias와 <code>.zshrc</code> 등록 관리</td>
</tr>
</table>

## 빠른 시작 및 통합 관리

```sh
git clone https://github.com/hee-develop/hee-tool-settings.git
cd hee-tool-settings
sh scripts/hee-tool-settings.sh install
```

루트 통합 CLI(`scripts/hee-tool-settings.sh`)로 모든 패키지를 한 번에 확인·설치·역수집할 수 있습니다.

- 상태 확인: `sh scripts/hee-tool-settings.sh status`
- 전체 설치: `sh scripts/hee-tool-settings.sh install`
- 특정 패키지만 선택: `sh scripts/hee-tool-settings.sh status --package claude-tools`, `--package herdr-tools`, `--package agy-tools`, `--package shell-tools`
- 변경 미리 보기: `sh scripts/hee-tool-settings.sh install --dry-run`
- 패키지 전용 옵션(`--only` 등)은 `--package`로 단일 패키지를 지정해 함께 넘깁니다.
- 대상 홈 루트는 `HEE_TOOL_SETTINGS_HOME`(기본 `$HOME`)으로 바꿀 수 있으며, 각 패키지의 `HEE_CLAUDE_TOOLS_HOME`·`HEE_HERDR_TOOLS_HOME`·`HEE_AGY_TOOLS_HOME`·`HEE_SHELL_TOOLS_HOME`이 우선합니다.

## 테스트 및 점검

```sh
npm test            # 루트 및 모든 패키지 테스트 실행
npm run test:herdr  # packages/herdr-tools 테스트
npm run test:agy    # packages/agy-tools 테스트
npm run test:claude # packages/claude-tools 테스트
npm run test:shell  # packages/shell-tools 테스트
npm run check       # herdr-tools 전체 검증
npm run scan        # 공개 전 개인정보 패턴 점검
```

## 라이선스 및 서드파티 출처

라이선스는 [LICENSE](LICENSE), 서드파티 출처와 파생물 고지는 [NOTICE](NOTICE)를 참고하세요.
