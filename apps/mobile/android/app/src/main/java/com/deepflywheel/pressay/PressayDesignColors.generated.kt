/* Generated from the Discord preset. Run pnpm run generate:native-sources from the mobile directory to update. */
package com.deepflywheel.pressay

object PressayDesignColors {
  fun background(dark: Boolean): Int =
    if (dark) 0xff050609.toInt() else 0xfff3f5fc.toInt()
  val float: Int = 0xff151822.toInt()
  val floatForeground: Int = 0xfffafcff.toInt()
  val floatSuccess: Int = 0xff57f287.toInt()
  val floatWarning: Int = 0xfffee75c.toInt()
  val floatDanger: Int = 0xffed4245.toInt()
  fun accent(dark: Boolean): Int =
    if (dark) 0xfffafcff.toInt() else 0xff17181d.toInt()
}
