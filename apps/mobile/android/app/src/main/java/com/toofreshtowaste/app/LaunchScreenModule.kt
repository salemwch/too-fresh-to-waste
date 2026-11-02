package com.toofreshtowaste.app

import android.os.SystemClock
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * Holds the launch screen (MainActivity's installSplashScreen) until JS has
 * drawn its first screen, so the user goes from the app icon straight to the
 * app: no blank frame, no spinner. `hide()` is called once by RootNavigator.
 *
 * A cap keeps a JS failure from leaving the launch screen up forever: past it
 * the launch screen goes and JS shows its own launch view (the same plain
 * background) until it is ready.
 */
class LaunchScreenModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = NAME

    @ReactMethod
    fun hide() {
        hidden = true
    }

    companion object {
        const val NAME = "LaunchScreen"

        /** Longest the launch screen waits for JS before giving way to its fallback. */
        private const val MAX_HOLD_MS = 8_000L

        @Volatile
        private var hidden = false

        private var shownAt = 0L

        fun onShown() {
            shownAt = SystemClock.uptimeMillis()
        }

        /** Polled by the SplashScreen every frame while it is up. */
        fun shouldKeepOnScreen(): Boolean =
            !hidden && SystemClock.uptimeMillis() - shownAt < MAX_HOLD_MS
    }
}
