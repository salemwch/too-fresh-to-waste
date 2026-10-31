package com.toofreshtowaste.app

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

// Same shape as LastKnownLocationPackage: BaseReactPackage, created lazily, a
// classic @ReactMethod module reached through NativeModules.
class NotificationChannelsPackage : BaseReactPackage() {
    override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
        if (name == NotificationChannelsModule.NAME) NotificationChannelsModule(reactContext) else null

    override fun getReactModuleInfoProvider(): ReactModuleInfoProvider = ReactModuleInfoProvider {
        mapOf(
            NotificationChannelsModule.NAME to ReactModuleInfo(
                name = NotificationChannelsModule.NAME,
                className = NotificationChannelsModule::class.java.name,
                canOverrideExistingModule = false,
                needsEagerInit = false,
                isCxxModule = false,
                isTurboModule = false,
            ),
        )
    }
}
