#include <jni.h>
#include <stdlib.h>
#include "_cgo_export.h"

#define METHOD(name) Java_com_t3tools_tailnet_Tailnet_##name

JNIEXPORT void JNICALL METHOD(nativeNetwork)(JNIEnv *env, jobject self, jstring json) {
    const char *s = (*env)->GetStringUTFChars(env, json, NULL);
    if (!s) return;
    T3Network((char *)s);
    (*env)->ReleaseStringUTFChars(env, json, s);
}

JNIEXPORT jint JNICALL METHOD(nativeOpen)(JNIEnv *env, jobject self, jstring dir, jstring name) {
    const char *path = (*env)->GetStringUTFChars(env, dir, NULL);
    if (!path) return 0;
    const char *device = (*env)->GetStringUTFChars(env, name, NULL);
    int port = device ? T3Open((char *)path, (char *)device) : 0;
    if (device) (*env)->ReleaseStringUTFChars(env, name, device);
    (*env)->ReleaseStringUTFChars(env, dir, path);
    return port;
}

JNIEXPORT void JNICALL METHOD(nativeNeed)(JNIEnv *env, jobject self, jint need) {
    T3Need(need);
}

JNIEXPORT jstring JNICALL METHOD(nativeStatus)(JNIEnv *env, jobject self, jboolean login) {
    char *s = T3Status(login);
    jstring value = (*env)->NewStringUTF(env, s);
    free(s);
    return value;
}
