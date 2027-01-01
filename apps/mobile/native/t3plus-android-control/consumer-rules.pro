-keep class com.t3tools.t3code.plus.control.BbAndroidControlPackage { *; }
-keep class ai.onnxruntime.** { *; }
-keepclassmembers class com.t3tools.t3code.plus.control.VoiceTimelineView$Engine {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class com.t3tools.t3code.plus.control.BbAndroidControlModule { *; }
-keepclassmembers class com.t3tools.t3code.plus.control.BbBridgeCoordinator {
    public *;
}
-keepattributes RuntimeVisibleAnnotations
-keep class com.facebook.react.uimanager.annotations.ReactProp { *; }
-keep class com.t3tools.t3code.plus.control.VoiceTimelineManager { *; }
-keep class com.t3tools.t3code.plus.control.VoiceTimelineView { *; }
# The Rust library finds these by their names.
-keep class com.t3tools.t3code.plus.control.sound.TinyAsrNative { *; }
