#include "pressay_word_count.h"

#include <algorithm>
#include <cstring>
#include <memory>
#include <string>
#include <string_view>

#include <unicode/ubrk.h>
#include <unicode/uchar.h>
#include <unicode/unorm2.h>
#include <unicode/uscript.h>

#include "emoji_sequences.h"

namespace {

using Text = std::u16string_view;

UChar32 next(Text text, int32_t &offset) {
  UChar32 codePoint;
  U16_NEXT(text.data(), offset, static_cast<int32_t>(text.size()), codePoint);
  return codePoint;
}

bool perChar(UChar32 codePoint) {
  return uscript_hasScript(codePoint, USCRIPT_HAN) ||
         uscript_hasScript(codePoint, USCRIPT_HIRAGANA) ||
         uscript_hasScript(codePoint, USCRIPT_KATAKANA);
}

bool dictionaryScript(UChar32 codePoint) {
  switch (u_getIntPropertyValue(codePoint, UCHAR_SCRIPT)) {
  case USCRIPT_THAI:
  case USCRIPT_LAO:
  case USCRIPT_KHMER:
  case USCRIPT_MYANMAR:
  case USCRIPT_TIBETAN:
    return true;
  default:
    return false;
  }
}

bool letterOrNumber(UChar32 codePoint) {
  return (U_GET_GC_MASK(codePoint) & (U_GC_L_MASK | U_GC_N_MASK)) != 0;
}

bool punctuationOrSymbol(UChar32 codePoint) {
  return (U_GET_GC_MASK(codePoint) & (U_GC_P_MASK | U_GC_S_MASK)) != 0;
}

bool separator(UChar32 codePoint) {
  if (u_isUWhiteSpace(codePoint) || codePoint == 0xFEFF || codePoint == 0x200B) {
    return true;
  }
  if (!punctuationOrSymbol(codePoint))
    return false;
  return (codePoint >= 0x3000 && codePoint <= 0x303F) ||
         (codePoint >= 0xFF00 && codePoint <= 0xFFEF) || codePoint == 0x2014 ||
         codePoint == 0x2026 || perChar(codePoint);
}

int32_t emojiEnd(Text text, int32_t start) {
  uint32_t nodeIndex = 0;
  int32_t longest = start;
  int32_t cursor = start;
  while (cursor < text.size()) {
    const auto codePoint = next(text, cursor);
    const auto &node = emojiNodes[nodeIndex];
    const auto first = emojiEdges + node.start;
    const auto last = first + node.size;
    const auto found =
        std::lower_bound(first, last, codePoint, [](const EmojiEdge &edge, UChar32 value) {
          return edge.codePoint < value;
        });
    if (found == last || found->codePoint != codePoint)
      break;
    nodeIndex = found->target;
    if (!emojiNodes[nodeIndex].terminal)
      continue;
    auto end = cursor;
    if (end < text.size() && text[end] == 0xFE0F)
      ++end;
    if (end == text.size() || text[end] != 0xFE0E)
      longest = end;
  }
  return longest;
}

struct ScriptClasses {
  bool dictionary = false;
  bool perChar = false;
  bool letterOrNumber = false;

  void add(UChar32 codePoint) {
    dictionary = dictionary || dictionaryScript(codePoint);
    perChar = perChar || ::perChar(codePoint);
    letterOrNumber = letterOrNumber || ::letterOrNumber(codePoint);
  }
};

int32_t countPerChar(Text text) {
  int32_t count = 0;
  bool containsLetterOrNumber = false;
  for (int32_t cursor = 0; cursor < text.size();) {
    const auto codePoint = next(text, cursor);
    if (perChar(codePoint)) {
      count += containsLetterOrNumber + !punctuationOrSymbol(codePoint);
      containsLetterOrNumber = false;
    } else {
      containsLetterOrNumber = containsLetterOrNumber || letterOrNumber(codePoint);
    }
  }
  return count + containsLetterOrNumber;
}

class Counter {
public:
  int32_t count(Text text) {
    int32_t total = 0;
    int32_t start = 0;
    ScriptClasses classes;
    for (int32_t cursor = 0; cursor < text.size();) {
      const int32_t boundary = cursor;
      const int32_t afterEmoji = emojiEnd(text, cursor);
      if (afterEmoji > cursor) {
        cursor = afterEmoji;
      } else {
        const auto codePoint = next(text, cursor);
        if (!separator(codePoint)) {
          classes.add(codePoint);
          continue;
        }
      }
      total += countToken(text.substr(start, boundary - start), classes);
      if (U_FAILURE(status))
        return -1;
      start = cursor;
      classes = {};
    }
    total += countToken(text.substr(start), classes);
    return U_FAILURE(status) ? -1 : total;
  }

private:
  int32_t countToken(Text text, const ScriptClasses &classes) {
    if (classes.dictionary)
      return countDictionary(text);
    if (classes.perChar)
      return countPerChar(text);
    return classes.letterOrNumber;
  }

  int32_t countDictionary(Text text) {
    if (!segmenter) {
      segmenter.reset(
          ubrk_open(UBRK_WORD, "root", text.data(), static_cast<int32_t>(text.size()), &status));
    } else {
      ubrk_setText(segmenter.get(), text.data(), static_cast<int32_t>(text.size()), &status);
    }
    if (U_FAILURE(status) || !segmenter) {
      if (U_SUCCESS(status))
        status = U_INTERNAL_PROGRAM_ERROR;
      return 0;
    }

    int32_t count = 0;
    int32_t from = ubrk_first(segmenter.get());
    for (int32_t to = ubrk_next(segmenter.get()); to != UBRK_DONE;
         from = to, to = ubrk_next(segmenter.get())) {
      if (ubrk_getRuleStatus(segmenter.get()) < UBRK_WORD_NONE_LIMIT)
        continue;
      auto part = text.substr(from, to - from);
      bool hasPerChar = false;
      for (int32_t cursor = 0; !hasPerChar && cursor < part.size();) {
        hasPerChar = perChar(next(part, cursor));
      }
      count += hasPerChar ? countPerChar(part) : 1;
    }
    return count;
  }

  UErrorCode status = U_ZERO_ERROR;
  std::unique_ptr<UBreakIterator, decltype(&ubrk_close)> segmenter{nullptr, ubrk_close};
};

} // namespace

extern "C" int32_t pressay_count_words(const uint16_t *text, int32_t length) {
  if (length == 0)
    return 0;
  if (!text || length < 0)
    return -1;

  UErrorCode status = U_ZERO_ERROR;
  const auto *nfc = unorm2_getNFCInstance(&status);
  if (U_FAILURE(status))
    return -1;
  std::u16string input(length, u'\0');
  std::memcpy(input.data(), text, input.size() * sizeof(uint16_t));
  const auto prefix = unorm2_spanQuickCheckYes(nfc, input.data(), length, &status);
  if (U_FAILURE(status))
    return -1;
  Counter counter;
  if (prefix == length)
    return counter.count(input);

  const auto required = unorm2_normalize(nfc, input.data(), length, nullptr, 0, &status);
  if (status != U_BUFFER_OVERFLOW_ERROR || required <= 0)
    return -1;
  std::u16string normalized(required, u'\0');
  status = U_ZERO_ERROR;
  unorm2_normalize(nfc, input.data(), length, normalized.data(), required, &status);
  return U_FAILURE(status) ? -1 : counter.count(normalized);
}
