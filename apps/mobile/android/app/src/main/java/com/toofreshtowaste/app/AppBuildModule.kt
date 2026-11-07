package com.toofreshtowaste.app

import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.pm.PackageInfoCompat
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule

/**
 * The installed build's identity, read from the package itself: `versionName`
 * (what Play shows) and `versionCode` (the integer Play requires to rise with
 * every upload, and what the API's minimum build is compared against).
 *
 * The app used to report the `APP_VERSION` value of its `.env`, which was
 * "1.0.0" in every build ever shipped, so no request said which build sent it.
 * Constants, not methods: they cannot change while the process runs.
 * https://developer.android.com/reference/androidx/core/content/pm/PackageInfoCompat#getLongVersionCode(android.content.pm.PackageInfo)
 */
class AppBuildModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = NAME

    override fun getConstants(): Map<String, Any> {
        val context = reactApplicationContext
        val info =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                context.packageManager.getPackageInfo(
                    context.packageName,
                    PackageManager.PackageInfoFlags.of(0),
                )
            } else {
                @Suppress("DEPRECATION")
                context.packageManager.getPackageInfo(context.packageName, 0)
            }
        return mapOf(
            "versionName" to (info.versionName ?: ""),
            // Play's ceiling is 2,100,000,000, inside a JS number and an Int.
            "versionCode" to PackageInfoCompat.getLongVersionCode(info).toDouble(),
        )
    }

    companion object {
        const val NAME = "AppBuild"
    }
}
