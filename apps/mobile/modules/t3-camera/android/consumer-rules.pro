# Its native code calls these by name (JniMessageCallback, InputData, LiteRtLmJniException), and the
# library ships no rules of its own: without this no answer of a live model arrives in a release.
-keep class com.google.ai.edge.litertlm.** { *; }
