package com.deepflywheel.pressay

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities

fun interface PressayNetworkState {
  fun isValidatedOnline(): Boolean
}

class AndroidPressayNetworkState(context: Context) : PressayNetworkState {
  private val connectivity = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager

  override fun isValidatedOnline(): Boolean {
    val capabilities = connectivity.getNetworkCapabilities(connectivity.activeNetwork) ?: return false
    return capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
      capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
  }
}
