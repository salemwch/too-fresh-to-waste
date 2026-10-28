package com.toofreshtowaste.app

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.location.LocationManager
import androidx.core.location.LocationManagerCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.PermissionAwareActivity
import com.google.android.gms.location.LocationServices

class LastKnownLocationModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = NAME

    @ReactMethod
    fun getLastKnownLocation(promise: Promise) {
        val client = LocationServices.getFusedLocationProviderClient(reactApplicationContext)
        try {
            client.lastLocation
                .addOnSuccessListener { location ->
                    if (location != null) {
                        val map = Arguments.createMap().apply {
                            putDouble("latitude", location.latitude)
                            putDouble("longitude", location.longitude)
                            putDouble("accuracy", location.accuracy.toDouble())
                            putDouble("timestamp", location.time.toDouble())
                        }
                        promise.resolve(map)
                    } else {
                        promise.resolve(null)
                    }
                }
                .addOnFailureListener { _ ->
                    promise.resolve(null)
                }
        } catch (e: SecurityException) {
            promise.resolve(null)
        }
    }

    /**
     * Whether location is on for the whole phone (the quick-settings switch).
     * Off, every fix fails however the app's permission stands, and only the
     * system's location settings turn it back on.
     * https://developer.android.com/reference/androidx/core/location/LocationManagerCompat#isLocationEnabled(android.location.LocationManager)
     */
    @ReactMethod
    fun isLocationEnabled(promise: Promise) {
        val manager = reactApplicationContext.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
        if (manager == null) {
            promise.resolve(null)
            return
        }
        promise.resolve(LocationManagerCompat.isLocationEnabled(manager))
    }

    /**
     * Asks for precise location over an approximate grant: FINE and COARSE
     * again, in one request, which is what makes Android show its upgrade
     * dialog. react-native-permissions and PermissionsAndroid both drop a
     * permission already granted (COARSE) and send FINE alone, which Android
     * says not to do ("ignored on some releases of Android 12").
     * https://developer.android.com/develop/sensors-and-location/location/permissions/runtime#upgrade-to-precise
     *
     * Resolves { fine, coarse } as "granted" / "denied" / "blocked" (refused
     * with "don't ask again", as react-native-permissions reads it), or null
     * when there is no activity to ask from. An interrupted request answers
     * with empty arrays: each permission is then read as it stands, "denied"
     * at worst, so the caller never asks a second time on its own.
     * https://developer.android.com/training/permissions/requesting#handle-denial
     */
    @ReactMethod
    fun requestPreciseLocation(promise: Promise) {
        val activity = reactApplicationContext.currentActivity as? PermissionAwareActivity
        if (activity == null) {
            promise.resolve(null)
            return
        }
        val permissions = arrayOf(
            Manifest.permission.ACCESS_FINE_LOCATION,
            Manifest.permission.ACCESS_COARSE_LOCATION,
        )
        activity.requestPermissions(permissions, PRECISE_REQUEST_CODE) { requestCode, asked, results ->
            if (requestCode != PRECISE_REQUEST_CODE) return@requestPermissions false
            val answer = Arguments.createMap()
            permissions.forEach { permission ->
                val result = results.getOrNull(asked.indexOf(permission))
                val status = when {
                    result == PackageManager.PERMISSION_GRANTED -> "granted"
                    // Interrupted: no answer, so what stands now, never "blocked".
                    result == null ->
                        if (reactApplicationContext.checkSelfPermission(permission) ==
                            PackageManager.PERMISSION_GRANTED
                        ) "granted" else "denied"
                    activity.shouldShowRequestPermissionRationale(permission) -> "denied"
                    else -> "blocked"
                }
                val key = if (permission == Manifest.permission.ACCESS_FINE_LOCATION) "fine" else "coarse"
                answer.putString(key, status)
            }
            promise.resolve(answer)
            true
        }
    }

    companion object {
        const val NAME = "LastKnownLocation"
        /** Distinct from react-native-permissions' codes, which count up from 0. */
        private const val PRECISE_REQUEST_CODE = 0x4C4C
    }
}
