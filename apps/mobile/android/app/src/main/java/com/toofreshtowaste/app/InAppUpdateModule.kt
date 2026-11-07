package com.toofreshtowaste.app

import android.app.Activity
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import com.google.android.play.core.appupdate.AppUpdateInfo
import com.google.android.play.core.appupdate.AppUpdateManager
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.appupdate.AppUpdateOptions
import com.google.android.play.core.install.InstallException
import com.google.android.play.core.install.InstallState
import com.google.android.play.core.install.InstallStateUpdatedListener
import com.google.android.play.core.install.model.ActivityResult
import com.google.android.play.core.install.model.AppUpdateType
import com.google.android.play.core.install.model.InstallStatus
import com.google.android.play.core.install.model.UpdateAvailability

/**
 * Google Play in-app updates (com.google.android.play:app-update).
 * https://developer.android.com/guide/playcore/in-app-updates/kotlin-java
 *
 * JS decides what to do (`useAppUpdate`); this module only reports what Play
 * says and starts what JS asks for:
 *
 * - `getUpdateInfo()` - availability, install status, the offered build and
 *   which flows Play allows. Rejects with Play's InstallErrorCode name (for
 *   instance ERROR_APP_NOT_OWNED for an app not installed from Play).
 * - `startUpdate(type)` - `startUpdateFlow`, whose Task carries the result, so
 *   nothing has to hook MainActivity's onActivityResult. Each AppUpdateInfo
 *   starts one flow only, so a fresh one is fetched every time.
 * - `completeUpdate()` - installs a flexible update once it is DOWNLOADED.
 * - "InAppUpdateInstallState" events while a flexible download runs.
 */
class InAppUpdateModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    private val manager: AppUpdateManager by lazy { AppUpdateManagerFactory.create(reactContext) }
    private var listenerCount = 0

    private val installListener = InstallStateUpdatedListener { state: InstallState ->
        val event = Arguments.createMap().apply {
            putString("status", installStatusName(state.installStatus()))
            putDouble("bytesDownloaded", state.bytesDownloaded().toDouble())
            putDouble("totalBytesToDownload", state.totalBytesToDownload().toDouble())
        }
        reactApplicationContext.emitDeviceEvent(EVENT_INSTALL_STATE, event)
    }

    override fun getName(): String = NAME

    @ReactMethod
    fun getUpdateInfo(promise: Promise) {
        manager.appUpdateInfo
            .addOnSuccessListener { info -> promise.resolve(describe(info)) }
            .addOnFailureListener { error -> reject(promise, error) }
    }

    @ReactMethod
    fun startUpdate(type: String, promise: Promise) {
        val updateType = when (type) {
            "immediate" -> AppUpdateType.IMMEDIATE
            "flexible" -> AppUpdateType.FLEXIBLE
            else -> {
                promise.reject("INVALID_UPDATE_TYPE", "Unknown update type: $type")
                return
            }
        }
        val activity: Activity = reactApplicationContext.currentActivity ?: run {
            promise.reject("NO_ACTIVITY", "No activity to show the update over")
            return
        }
        manager.appUpdateInfo
            .addOnSuccessListener { info ->
                val options = AppUpdateOptions.newBuilder(updateType).build()
                // An immediate update the app started and left (the user went
                // home mid-install) is resumed whatever isUpdateTypeAllowed says.
                val resuming = updateType == AppUpdateType.IMMEDIATE &&
                    info.updateAvailability() == UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS
                if (!resuming && !info.isUpdateTypeAllowed(options)) {
                    promise.reject("UPDATE_TYPE_NOT_ALLOWED", "Play does not allow a $type update now")
                    return@addOnSuccessListener
                }
                manager.startUpdateFlow(info, activity, options)
                    .addOnSuccessListener { code -> promise.resolve(flowResultName(code)) }
                    .addOnFailureListener { error -> reject(promise, error) }
            }
            .addOnFailureListener { error -> reject(promise, error) }
    }

    @ReactMethod
    fun completeUpdate(promise: Promise) {
        manager.completeUpdate()
            .addOnSuccessListener { promise.resolve(null) }
            .addOnFailureListener { error -> reject(promise, error) }
    }

    /** NativeEventEmitter calls these; Play is listened to only while JS listens. */
    @ReactMethod
    fun addListener(@Suppress("UNUSED_PARAMETER") eventName: String) {
        if (listenerCount == 0) manager.registerListener(installListener)
        listenerCount += 1
    }

    @ReactMethod
    fun removeListeners(count: Double) {
        listenerCount = (listenerCount - count.toInt()).coerceAtLeast(0)
        if (listenerCount == 0) manager.unregisterListener(installListener)
    }

    override fun invalidate() {
        manager.unregisterListener(installListener)
        listenerCount = 0
        super.invalidate()
    }

    private fun describe(info: AppUpdateInfo): WritableMap = Arguments.createMap().apply {
        putString("availability", availabilityName(info.updateAvailability()))
        putString("installStatus", installStatusName(info.installStatus()))
        putDouble("availableVersionCode", info.availableVersionCode().toDouble())
        putBoolean("immediateAllowed", info.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE))
        putBoolean("flexibleAllowed", info.isUpdateTypeAllowed(AppUpdateType.FLEXIBLE))
        val staleness = info.clientVersionStalenessDays()
        if (staleness == null) putNull("stalenessDays") else putInt("stalenessDays", staleness)
    }

    private fun reject(promise: Promise, error: Exception) {
        val code = (error as? InstallException)?.let { installErrorName(it.errorCode) } ?: "UNKNOWN"
        promise.reject(code, error.message, error)
    }

    companion object {
        const val NAME = "InAppUpdate"
        const val EVENT_INSTALL_STATE = "InAppUpdateInstallState"

        fun availabilityName(value: Int): String = when (value) {
            UpdateAvailability.UPDATE_NOT_AVAILABLE -> "not_available"
            UpdateAvailability.UPDATE_AVAILABLE -> "available"
            UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS -> "in_progress"
            else -> "unknown"
        }

        fun installStatusName(value: Int): String = when (value) {
            InstallStatus.PENDING -> "pending"
            InstallStatus.DOWNLOADING -> "downloading"
            InstallStatus.DOWNLOADED -> "downloaded"
            InstallStatus.INSTALLING -> "installing"
            InstallStatus.INSTALLED -> "installed"
            InstallStatus.FAILED -> "failed"
            InstallStatus.CANCELED -> "canceled"
            else -> "unknown"
        }

        /** startUpdateFlow's result: the Activity result codes the flow documents. */
        fun flowResultName(code: Int): String = when (code) {
            Activity.RESULT_OK -> "accepted"
            Activity.RESULT_CANCELED -> "canceled"
            ActivityResult.RESULT_IN_APP_UPDATE_FAILED -> "failed"
            else -> "failed"
        }

        fun installErrorName(code: Int): String = when (code) {
            -3 -> "ERROR_API_NOT_AVAILABLE"
            -4 -> "ERROR_INVALID_REQUEST"
            -5 -> "ERROR_INSTALL_UNAVAILABLE"
            -6 -> "ERROR_INSTALL_NOT_ALLOWED"
            -7 -> "ERROR_DOWNLOAD_NOT_PRESENT"
            -8 -> "ERROR_INSTALL_IN_PROGRESS"
            -9 -> "ERROR_PLAY_STORE_NOT_FOUND"
            -10 -> "ERROR_APP_NOT_OWNED"
            -100 -> "ERROR_INTERNAL_ERROR"
            else -> "UNKNOWN"
        }
    }
}
