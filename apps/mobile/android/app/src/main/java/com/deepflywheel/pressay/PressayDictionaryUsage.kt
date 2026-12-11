package com.deepflywheel.pressay

import org.json.JSONArray
import org.json.JSONObject
import java.text.Normalizer

/**
 * Dictionary usage statistics for delivered runs: counts how often each injected vocabulary term occurs in the
 * delivered text and turns the hits into one `use` line of the keyboard dictionary log (`dictionary.keyboard.jsonl`,
 * storage `DICTIONARY_USED_LINE_SCHEMA`). The host app merges the line into `frequencyUsed` / `lastUsedAt`.
 *
 * Hit counting is the shared fallback of `countDictionaryHitsWithoutSegmenter` (contracts `dictionary.ts`): a term
 * hits only where it starts at a word unit and ends at one. Each Han / Hiragana / Katakana character is one unit;
 * any other run of letters, digits and marks is one unit. Units are found by code point classification instead of a
 * regex with script properties, since Android's ICU-backed `Pattern` and the JVM disagree on that syntax.
 *
 * The delivered text itself is never written: only the matched terms and their counts.
 */
class PressayDictionaryUsage {
  /** Task IDs that already produced a line in this process: a second delivery callback writes nothing. */
  private val recorded = LinkedHashSet<String>()

  /**
   * The `use` line for task [id] whose delivered text is [text], or null when nothing hit, the ID is invalid, or a
   * line was already produced for this ID. Marks the ID as recorded only when a line is returned.
   */
  fun line(id: String, text: String, terms: List<String>, usedAtIso: String): String? {
    if (id.isEmpty() || id.length > ID_MAX_LENGTH || id in recorded) return null
    val words = JSONArray()
    for ((word, count) in countHits(text, terms)) {
      if (words.length() >= WORDS_MAX) break
      if (word.isEmpty() || word.length > WORD_MAX_LENGTH) continue
      words.put(JSONObject().put("word", word).put("count", count.coerceAtMost(COUNT_MAX)))
    }
    if (words.length() == 0) return null
    recorded.add(id)
    while (recorded.size > RECORDED_LIMIT) recorded.remove(recorded.first())
    return JSONObject()
      .put("op", "use")
      .put("id", id)
      .put("words", words)
      .put("usedAt", usedAtIso)
      .toString()
  }

  /** Drop the recorded IDs (account change): they belong to the previous account's runs. */
  fun clear() {
    recorded.clear()
  }

  companion object {
    private const val ID_MAX_LENGTH = 64
    private const val WORD_MAX_LENGTH = 100
    private const val WORDS_MAX = 200
    private const val COUNT_MAX = 1000
    private const val RECORDED_LIMIT = 64

    /** Words of [vocabulary] (the `{word, heardAs}` list injected into the run). */
    fun terms(vocabulary: JSONArray): List<String> {
      val terms = ArrayList<String>(vocabulary.length())
      for (index in 0 until vocabulary.length()) {
        val word = vocabulary.optJSONObject(index)?.optString("word").orEmpty()
        if (word.isNotEmpty()) terms.add(word)
      }
      return terms
    }

    /** Occurrences of each term in [text]; only terms with at least one hit, keyed by the term as given. */
    fun countHits(text: String, terms: List<String>): LinkedHashMap<String, Int> {
      val counts = LinkedHashMap<String, Int>()
      if (text.isBlank() || terms.isEmpty()) return counts
      val normalized = Normalizer.normalize(text, Normalizer.Form.NFKC)
      val starts = ArrayList<Int>()
      val ends = HashSet<Int>()
      wordUnits(normalized) { start, end ->
        starts.add(start)
        ends.add(end)
      }
      if (starts.isEmpty()) return counts
      for (term in terms) {
        val normalizedTerm = Normalizer.normalize(term, Normalizer.Form.NFKC).trim()
        if (normalizedTerm.isEmpty()) continue
        val lowered = normalizedTerm.lowercase()
        val length = normalizedTerm.length
        var hits = 0
        for (start in starts) {
          val end = start + length
          if (end > normalized.length || end !in ends) continue
          if (normalized.substring(start, end).lowercase() == lowered) hits += 1
        }
        if (hits > 0) counts[term] = hits
      }
      return counts
    }

    /** Word units of [text] in UTF-16 offsets, the fallback pattern of contracts `fallbackBoundaries`. */
    private inline fun wordUnits(text: String, unit: (start: Int, end: Int) -> Unit) {
      var index = 0
      var runStart = -1
      while (index < text.length) {
        val codePoint = text.codePointAt(index)
        val next = index + Character.charCount(codePoint)
        if (isKanaOrHan(codePoint)) {
          if (runStart >= 0) unit(runStart, index)
          runStart = -1
          unit(index, next)
        } else if (isLetterNumberOrMark(codePoint)) {
          if (runStart < 0) runStart = index
        } else if (runStart >= 0) {
          unit(runStart, index)
          runStart = -1
        }
        index = next
      }
      if (runStart >= 0) unit(runStart, text.length)
    }

    private fun isKanaOrHan(codePoint: Int): Boolean = when (Character.UnicodeScript.of(codePoint)) {
      Character.UnicodeScript.HAN, Character.UnicodeScript.HIRAGANA, Character.UnicodeScript.KATAKANA -> true
      else -> false
    }

    /** `\p{L}`, `\p{N}` and `\p{M}`: every letter, number and mark category. */
    private fun isLetterNumberOrMark(codePoint: Int): Boolean = when (Character.getType(codePoint)) {
      Character.UPPERCASE_LETTER.toInt(),
      Character.LOWERCASE_LETTER.toInt(),
      Character.TITLECASE_LETTER.toInt(),
      Character.MODIFIER_LETTER.toInt(),
      Character.OTHER_LETTER.toInt(),
      Character.DECIMAL_DIGIT_NUMBER.toInt(),
      Character.LETTER_NUMBER.toInt(),
      Character.OTHER_NUMBER.toInt(),
      Character.NON_SPACING_MARK.toInt(),
      Character.ENCLOSING_MARK.toInt(),
      Character.COMBINING_SPACING_MARK.toInt() -> true
      else -> false
    }
  }
}
