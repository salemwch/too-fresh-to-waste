package com.toofreshtowaste.app

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * What the phone does with one of the app's notification channels, and the
 * way to its settings page. Reads only: nothing here changes a setting, and
 * the notification permission itself (Android 13+) stays with
 * react-native-permissions.
 *
 * https://developer.android.com/develop/ui/views/notifications/channels#UpdateChannel
 */
class NotificationChannelsModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = NAME

    /**
     * Resolves `{ state, reason?, appEnabled }`. `state` is the channel's own,
     * checked in this order:
     * - below API 26: `unsupported` (channels do not exist);
     * - no such channel: `unknown`, reason `missing` (never `enabled`: nothing
     *   says it would show);
     * - importance NONE: `disabled`, reason `channel` (LOW and MIN still show,
     *   quietly, so they are `enabled`);
     * - API 28+, its group blocked: `disabled`, reason `group`;
     * - otherwise `enabled`.
     * `appEnabled` is the app-wide switch, kept apart: an app-wide block is the
     * notification permission's to report, never a channel state.
     */
    @ReactMethod
    fun getChannelState(channelId: String, promise: Promise) {
        try {
            val (state, reason) = stateOf(channelId)
            val answer = Arguments.createMap().apply {
                putString("state", state)
                if (reason != null) putString("reason", reason)
                putBoolean("appEnabled", appEnabled())
            }
            promise.resolve(answer)
        } catch (e: RuntimeException) {
            promise.reject(E_READ, "Could not read the notification channel", e)
        }
    }

    /**
     * Opens the channel's own settings page (API 26+), or the app's
     * notification page when the channel page cannot help (the whole app or
     * the channel's group is off, the channel is missing or cannot be read);
     * below API 26, the app's details page. Resolves whether a page was
     * opened: false, never an unsettled promise, when no page would start.
     * https://developer.android.com/reference/android/provider/Settings#ACTION_CHANNEL_NOTIFICATION_SETTINGS
     */
    @ReactMethod
    fun openChannelSettings(channelId: String, promise: Promise) {
        val opened = try {
            val packageName = reactApplicationContext.packageName
            val intent = when {
                Build.VERSION.SDK_INT < Build.VERSION_CODES.O -> appDetailsIntent(packageName)
                needsAppPage(channelId) ->
                    Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                        .putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
                else ->
                    Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                        .putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
                        .putExtra(Settings.EXTRA_CHANNEL_ID, channelId)
            }
            start(intent) || start(appDetailsIntent(packageName))
        } catch (e: RuntimeException) {
            false
        }
        promise.resolve(opened)
    }

    private fun appEnabled(): Boolean =
        NotificationManagerCompat.from(reactApplicationContext).areNotificationsEnabled()

    /** A state that cannot be read sends the user to the app's page too, which always helps. */
    private fun needsAppPage(channelId: String): Boolean =
        try {
            !appEnabled() || stateOf(channelId).second in APP_PAGE_REASONS
        } catch (e: RuntimeException) {
            true
        }

    private fun stateOf(channelId: String): Pair<String, String?> {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return "unsupported" to null
        val manager = reactApplicationContext.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            ?: return "unknown" to "missing"
        val channel = manager.getNotificationChannel(channelId) ?: return "unknown" to "missing"
        if (channel.importance == NotificationManager.IMPORTANCE_NONE) return "disabled" to "channel"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val group = channel.group?.let { manager.getNotificationChannelGroup(it) }
            if (group?.isBlocked == true) return "disabled" to "group"
        }
        return "enabled" to null
    }

    private fun appDetailsIntent(packageName: String): Intent =
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName"))

    /**
     * From the activity when there is one; otherwise as a new task from the
     * app context. False when it would not start: no such page, or a page
     * that refuses the caller (a SecurityException on some OEM builds).
     */
    private fun start(intent: Intent): Boolean {
        val activity = reactApplicationContext.currentActivity
        return try {
            if (activity != null) {
                activity.startActivity(intent)
            } else {
                reactApplicationContext.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            true
        } catch (e: RuntimeException) {
            false
        }
    }

    companion object {
        const val NAME = "NotificationChannels"
        private const val E_READ = "E_CHANNEL_READ"
        /** Channel states the channel page cannot fix: the app's notification page can. */
        private val APP_PAGE_REASONS: Set<String?> = setOf("group", "missing")
    }
}
