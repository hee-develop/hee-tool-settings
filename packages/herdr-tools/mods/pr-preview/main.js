// PR 미리보기: 오른쪽 패널의 PR 탭(브랜치의 PR 본문 초안과 변경 파일 목록)과, 파일을 눌렀을 때 왼쪽 작업 영역에 뜨는 diff 탭.
// 한 mod가 props로 역할을 나눈다(herdr-mod-self-overlay-menu-pattern과 같은 방식):
//   props { diff: true, root, base, path, oldPath? }  왼쪽 탭에 뜨는 파일 diff(diff.js)
//   그 외(레이아웃의 props { bare: true, panel: true })  오른쪽 패널의 PR 탭(panel.js)
// 주의: 메서드 이름 close는 herdr의 정리 훅이라 다른 용도로 쓰지 않는다(여기서는 감시 취소에만 쓴다).
import { View } from "gpui-kit";
import { props } from "herdr";
import { Panel } from "./panel.js";
import { DiffView } from "./diff.js";

export default class PrPreview extends View {
  init(_props, cx) {
    this.part = props()?.diff ? new DiffView() : new Panel();
    this.part.init(cx);
  }

  render(cx) {
    return this.part.render(cx);
  }

  async close(_cx) {
    this.part.dispose?.();
  }
}
