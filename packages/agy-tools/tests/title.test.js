import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const PKG = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(PKG, "title", "title.sh");
const hasSystemJq = existsSync("/usr/bin/jq");

function runTitle(payload, pbtxtByConv = {}) {
  const home = mkdtempSync(join(tmpdir(), "agy-title-"));
  const tmp = join(home, "tmp");
  mkdirSync(tmp, { recursive: true });
  try {
    const annDir = join(home, ".gemini", "antigravity-cli", "annotations");
    for (const [id, content] of Object.entries(pbtxtByConv)) {
      mkdirSync(annDir, { recursive: true });
      writeFileSync(join(annDir, `${id}.pbtxt`), content);
    }
    return spawnSync("sh", [SCRIPT], {
      input: JSON.stringify(payload),
      env: { ...process.env, HOME: home, TMPDIR: tmp },
      encoding: "utf8",
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test("annotations/<id>.pbtxt의 title: 항목(일반 따옴표 문자열)을 최우선으로 읽는다", { skip: !hasSystemJq }, () => {
  const res = runTitle(
    {
      conversation_id: "conv-123",
      conversation_title: "Fallback Title",
      workspace: { current_dir: "/workspace/my-proj" },
    },
    { "conv-123": 'updated_at: 123\ntitle: "Live Annotation Title"\n' },
  );
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, "Live Annotation Title\n");
});

test("annotations/<id>.pbtxt의 이스케이프 문자열을 복원하고 제어문자를 공백으로 치환한다", { skip: !hasSystemJq }, () => {
  const res = runTitle(
    { conversation_id: "conv_esc" },
    { conv_esc: 'title: "  First\\nSecond\\t\\"Quoted\\"  "\n' },
  );
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, 'First Second "Quoted"\n');
});

test("한 줄 pbtxt에 title 뒤에 다른 필드가 이어져도 title 값만 추출한다", { skip: !hasSystemJq }, () => {
  const res1 = runTitle(
    { conversation_id: "conv-compact" },
    {
      "conv-compact":
        'title:"demo"  last_user_view_time:{seconds:1798387472  nanos:851999000}  marked_as_unread:false',
    },
  );
  assert.equal(res1.status, 0, res1.stderr);
  assert.equal(res1.stdout, "demo\n");

  // 뒤에 또 다른 따옴표 필드가 이어지는 경우에도 첫 title 문자열만 추출한다
  const res2 = runTitle(
    { conversation_id: "conv-trailing-quote" },
    {
      "conv-trailing-quote":
        'title:"Cross-Border Service" last_user_view_time:{seconds:1797760234 nanos:64700000} side_question_cascade_ids:"00000000-0000-0000-0000-000000000000"',
    },
  );
  assert.equal(res2.status, 0, res2.stderr);
  assert.equal(res2.stdout, "Cross-Border Service\n");

  // 이스케이프된 따옴표와 역슬래시가 포함된 경우에도 뒤 필드를 섞지 않는다
  const res3 = runTitle(
    { conversation_id: "conv-compact-esc" },
    {
      "conv-compact-esc":
        'title:"Say \\"hi\\" \\\\"  last_user_view_time:{seconds:1798387472}  marked_as_unread:false',
    },
  );
  assert.equal(res3.status, 0, res3.stderr);
  assert.equal(res3.stdout, 'Say "hi" \\\n');

  // title이 줄의 첫 필드가 아니어도 추출한다
  const res4 = runTitle(
    { conversation_id: "conv-non-leading" },
    {
      "conv-non-leading":
        'last_user_view_time:{seconds:1798387472}  title:"나중에 나온 제목"  marked_as_unread:false',
    },
  );
  assert.equal(res4.status, 0, res4.stderr);
  assert.equal(res4.stdout, "나중에 나온 제목\n");
});

test("annotations의 title이 빈 문자열이면 stdin conversation_title로 폴백한다", { skip: !hasSystemJq }, () => {
  const res = runTitle(
    {
      conversation_id: "conv-empty",
      conversation_title: "Fallback Title",
    },
    {
      "conv-empty": 'title:""  last_user_view_time:{seconds:1798387472}',
    },
  );
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, "Fallback Title\n");
});

test("annotations가 없으면 stdin conversation_title로 폴백하고 제어문자를 정리한다", { skip: !hasSystemJq }, () => {
  const res = runTitle({
    conversation_id: "missing-conv",
    conversation_title: "  Stdin\tTitle\nHere  ",
    workspace: { current_dir: "/workspace/my-proj" },
  });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, "Stdin Title Here\n");
});

test("annotations와 conversation_title이 모두 없으면 workspace.current_dir(또는 cwd) basename으로 폴백한다", { skip: !hasSystemJq }, () => {
  const res1 = runTitle({
    conversation_id: "missing-conv",
    workspace: { current_dir: "/workspace/demo-app/" },
  });
  assert.equal(res1.status, 0, res1.stderr);
  assert.equal(res1.stdout, "demo-app\n");

  const res2 = runTitle({
    cwd: "/workspace/cwd-app",
  });
  assert.equal(res2.status, 0, res2.stderr);
  assert.equal(res2.stdout, "cwd-app\n");
});

test("모든 제목 정보가 없으면 Antigravity로 폴백한다", { skip: !hasSystemJq }, () => {
  const res = runTitle({});
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, "Antigravity\n");
});
