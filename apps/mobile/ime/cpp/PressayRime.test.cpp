// Host behavior test for the core of the engine session
//.
//
// Link Host Edition of librime, loading the actual compiled output of build-rime-schema.mjs: It is
// perceivable by the user Results (whole sentence, abbreviation, word by word on screen, page
// turning), not the internal state of librime. Compiled and run from
// scripts/verification/test-ime.mjs: argv[1] is the scheme directory (under build/), and argv[2] is
// the writable directory.

#include <cstdio>
#include <cstdlib>
#include <string>

#include "PressayRime.h"

using pressay::ime::Session;
using pressay::ime::Snapshot;

namespace {

int failures = 0;

void expect(bool condition, const std::string &what) {
  if (condition)
    return;
  ++failures;
  std::fprintf(stderr, "FAIL: %s\n", what.c_str());
}

Snapshot typeAll(Session &session, const std::string &keys) {
  Snapshot last = session.snapshot();
  for (const char key : keys)
    last = session.type(key);
  return last;
}

std::string first(const Snapshot &snapshot) {
  return snapshot.candidates.empty() ? std::string("<none>") : snapshot.candidates.front().text;
}

bool contains(const Snapshot &snapshot, const std::string &text, size_t within) {
  for (size_t i = 0; i < snapshot.candidates.size() && i < within; ++i) {
    if (snapshot.candidates[i].text == text)
      return true;
  }
  return false;
}

void expectFirst(Session &session, const std::string &keys, const std::string &expected) {
  session.clear();
  const Snapshot snapshot = typeAll(session, keys);
  expect(first(snapshot) == expected, keys + " 首选应为 " + expected + "，实际 " + first(snapshot));
}

void expectWithin(Session &session, const std::string &keys, const std::string &expected,
                  size_t within) {
  session.clear();
  const Snapshot snapshot = typeAll(session, keys);
  expect(contains(snapshot, expected, within), keys + " 前 " + std::to_string(within) +
                                                   " 个候选应含 " + expected + "，首选 " +
                                                   first(snapshot));
}

} // namespace

int main(int argc, char **argv) {
  if (argc < 3) {
    std::fprintf(stderr, "usage: %s <shared-dir> <user-dir>\n", argv[0]);
    return 2;
  }
  expect(Session::initialize(argv[1], argv[2]), "librime 初始化");
  Session session("zh_hans_pinyin");
  expect(session.snapshot().ready, "zh_hans_pinyin 会话建立");

  // The in-house engine picked `进` as the first single-character candidate, then produced
  // `进天天其真好` after repeated Space presses. That full-sentence result prompted the engine
  // switch.
  expectFirst(session, "jintiantianqizhenhao", "今天天气真好");
  expectFirst(session, "wojintianqushanghai", "我今天去上海");
  expectFirst(session, "zhongguoren", "中国人");
  expectFirst(session, "woaini", "我爱你");
  expectFirst(session, "nihao", "你好");
  expectFirst(session, "women", "我们");

  // Abbreviations: full initials, single initials, two letters for zh/ch/sh, as well as mixed use
  // of full and abbreviated initials.
  expectWithin(session, "xx", "学习", 12);
  expectWithin(session, "w", "我", 3);
  expectWithin(session, "sm", "什么", 3);
  expectWithin(session, "wsm", "为什么", 3);
  expectWithin(session, "bjdx", "北京大学", 3);
  expectWithin(session, "zhongg", "中国", 3);

  // Space is the preferred option for the upper screen, and the buffer is cleared accordingly.
  session.clear();
  typeAll(session, "women");
  Snapshot confirmed = session.confirm();
  expect(confirmed.commit == "我们", "women 空格上屏应为 我们，实际 " + confirmed.commit);
  expect(!confirmed.composing(), "上屏后缓冲应清空");

  // Partial Selection: First select "Today", buffer the remaining code, then space out the entire
  // sentence on the screen.
  session.clear();
  Snapshot partial = typeAll(session, "jintiantianqi");
  int index = -1;
  for (size_t i = 0; i < partial.candidates.size(); ++i) {
    if (partial.candidates[i].text == "今天")
      index = static_cast<int>(i);
  }
  expect(index >= 0, "jintiantianqi 首页应含 今天");
  if (index >= 0) {
    Snapshot afterSelect = session.select(index);
    expect(afterSelect.commit.empty(), "部分选中不应上屏");
    expect(afterSelect.composing(), "部分选中后缓冲应保留剩余编码");
    Snapshot done = session.confirm();
    expect(done.commit == "今天天气", "续组后应上屏 今天天气，实际 " + done.commit);
  }

  // return: Original encoding string displayed on the screen; backspace: Deleting one encoding
  // character.
  session.clear();
  typeAll(session, "nih");
  Snapshot deleted = session.backspace();
  expect(deleted.input == "ni", "backspace 后缓冲应为 ni，实际 " + deleted.input);
  Snapshot raw = session.commitRaw();
  expect(raw.commit == "ni" && !raw.composing(), "return 应上屏原始编码 ni，实际 " + raw.commit);
  Snapshot empty = session.backspace();
  expect(!empty.composing() && empty.commit.empty(), "缓冲已空时 backspace 交回调用方");

  // Page turning: 12 pages per page, page numbers increase when turning backward, and return to the
  // homepage when turning forward.
  session.clear();
  Snapshot page0 = typeAll(session, "shi");
  expect(page0.candidates.size() == 12 && !page0.isLastPage, "shi 首页应满 12 个且不是末页");
  Snapshot page1 = session.changePage(false);
  expect(page1.pageNo == 1, "向后翻页后页码应为 1");
  Snapshot back = session.changePage(true);
  expect(back.pageNo == 0, "向前翻页后应回到首页");

  // The line format requires quotes, backslashes, and control characters to be escaped.
  Snapshot wire;
  wire.commit = "a\"b\\c\n";
  const std::string json = wire.toJson();
  expect(json.find("\"commit\":\"a\\\"b\\\\c\\n\"") != std::string::npos, "toJson 转义：" + json);

  if (failures > 0) {
    std::fprintf(stderr, "%d 项失败\n", failures);
    return 1;
  }
  std::printf("ime: 全部通过\n");
  return 0;
}
