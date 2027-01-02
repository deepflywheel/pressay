package com.deepflywheel.pressay

import java.text.Normalizer
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

/** Read-only view of the host dictionary plus keyboard changes awaiting merge. */
internal object PressayLearning {
  data class Entry(val id: String, val word: String, val forms: List<String>, val deleted: Boolean)
  fun short(word: String) = if (word.length > 14) word.take(7) + "…" + word.takeLast(7) else word
  private fun key(word: String) = Normalizer.normalize(word, Normalizer.Form.NFKC).trim().lowercase()
  private fun strings(array: JSONArray?) = (0 until (array?.length() ?: 0)).map { array!!.optString(it) }
  fun lines(log: String?) = log.orEmpty().lineSequence().mapNotNull { runCatching { JSONObject(it) }.getOrNull() }.toList()
  fun cancelled(lines: List<JSONObject>) = lines.filter { it.optString("op") == "undo" }
    .flatMap { strings(it.optJSONArray("targets")) }.toSet()

  fun entries(file: JSONObject?, log: String?): MutableMap<String, Entry> {
    val result = mutableMapOf<String, Entry>()
    val entries = file?.optJSONArray("entries") ?: JSONArray()
    for (i in 0 until entries.length()) {
      val row = entries.optJSONObject(i) ?: continue
      val word = row.optString("word")
      result[key(word)] = Entry(row.optString("id"), word, strings(row.optJSONArray("heardAs")), !row.isNull("deletedAt"))
    }
    val consumed = strings(file?.optJSONArray("keyboardLogConsumed")).toSet()
    val lines = lines(log)
    val cancelled = cancelled(lines)
    for (line in lines) {
      if (line.optString("op") != "learn") continue
      val id = line.optString("id")
      val word = line.optString("word")
      val old = result[key(word)]
      if (id in consumed) {
        if (id in cancelled && matches(result, line)) {
          result[key(word)] = old!!.copy(forms = strings(line.optJSONArray("previous")), deleted = !line.has("previous"))
        }
      } else if (id !in cancelled) {
        result[key(word)] = Entry(old?.id ?: id, old?.word ?: word, (old?.forms.orEmpty() + line.optString("heardAs")).takeLast(3), false)
      }
    }
    return result
  }

  fun matches(entries: Map<String, Entry>, line: JSONObject): Boolean {
    val row = entries[key(line.optString("word"))] ?: return false
    return !row.deleted && row.id == line.optString("entryId", line.optString("id")) &&
      row.word == line.optString("word") && row.forms.lastOrNull() == line.optString("heardAs")
  }

  fun prepare(entries: MutableMap<String, Entry>, word: String, heardAs: String): JSONObject? {
    val old = entries[key(word)]
    val form = Normalizer.normalize(heardAs, Normalizer.Form.NFKC).trim()
    if (key(form) == key(word) || (old != null && !old.deleted && old.forms.any { key(it) == key(form) })) return null
    val id = UUID.randomUUID().toString()
    val line = JSONObject().put("op", "learn").put("id", id).put("word", old?.word ?: word)
      .put("heardAs", form).put("createdAt", PressayStore.nowIso())
    if (old != null) {
      line.put("entryId", old.id)
      if (!old.deleted) line.put("previous", JSONArray(old.forms))
    }
    entries[key(word)] = Entry(old?.id ?: id, old?.word ?: word, (old?.forms.orEmpty() + form).takeLast(3), false)
    return line
  }
}
