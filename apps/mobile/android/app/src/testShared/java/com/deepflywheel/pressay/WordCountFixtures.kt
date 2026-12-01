package com.deepflywheel.pressay

import org.json.JSONObject

internal fun wordCountFixtureMismatches(json: String): List<String> {
  val cases = JSONObject(json).getJSONArray("countWords")
  check(cases.length() > 0) { "字数计量夹具为空" }
  return (0 until cases.length()).mapNotNull { index ->
    val case = cases.getJSONObject(index)
    val actual = PressayWordCount.count(case.getString("text"))
    val expected = case.getInt("expected")
    if (actual == expected) null else "${case.getString("name")}: 期望 $expected，实际 $actual"
  }
}
