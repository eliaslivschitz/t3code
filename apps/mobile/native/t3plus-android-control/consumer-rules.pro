-keep class com.t3tools.t3code.plus.control.BbAndroidControlPackage { *; }
-keep class com.t3tools.t3code.plus.control.Tailnet { native <methods>; }
-keep class ai.onnxruntime.** { *; }
-keepclassmembers class com.t3tools.t3code.plus.control.VoiceTimelineView$Engine {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class com.t3tools.t3code.plus.control.BbAndroidControlModule { *; }
-keepclassmembers class com.t3tools.t3code.plus.control.BbBridgeCoordinator {
    public *;
}
-keepclassmembers class com.facebook.react.modules.core.JavaTimerManager { *; }
-keepclassmembers class com.facebook.react.modules.core.TimingModule { *; }
-keepclassmembers class com.facebook.react.runtime.ReactInstance { *; }
-keepclassmembers class com.facebook.react.runtime.ReactHostImpl { *; }
-keepattributes RuntimeVisibleAnnotations
-keep class com.facebook.react.uimanager.annotations.ReactProp { *; }
-keep class com.t3tools.t3code.plus.control.VoiceTimelineManager { *; }
-keep class com.t3tools.t3code.plus.control.VoiceTimelineView { *; }
