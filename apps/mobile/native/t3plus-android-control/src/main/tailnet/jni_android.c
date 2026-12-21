#include <jni.h>
#include <stdlib.h>
#include "_cgo_export.h"

#define METHOD(name) Java_com_t3tools_t3code_plus_control_Tailnet_##name

JNIEXPORT jboolean JNICALL METHOD(nativeNetwork)(JNIEnv *env, jobject self, jstring json) {
    const char *s = (*env)->GetStringUTFChars(env, json, NULL);
    if (!s) return JNI_FALSE;
    int ok = T3Network((char *)s);
    (*env)->ReleaseStringUTFChars(env, json, s);
    return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jint JNICALL METHOD(nativeStart)(JNIEnv *env, jobject self, jstring dir, jstring token) {
    const char *path = (*env)->GetStringUTFChars(env, dir, NULL);
    if (!path) return 0;
    const char *secret = (*env)->GetStringUTFChars(env, token, NULL);
    int port = secret ? T3Start((char *)path, (char *)secret) : 0;
    if (secret) (*env)->ReleaseStringUTFChars(env, token, secret);
    (*env)->ReleaseStringUTFChars(env, dir, path);
    return port;
}

JNIEXPORT void JNICALL METHOD(nativeStop)(JNIEnv *env, jobject self) {
    T3Stop();
}

JNIEXPORT jstring JNICALL METHOD(nativeStatus)(JNIEnv *env, jobject self, jboolean login) {
    char *s = T3Status(login);
    jstring value = (*env)->NewStringUTF(env, s);
    free(s);
    return value;
}
