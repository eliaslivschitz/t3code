import type { DictationReference } from "@t3tools/sound-studio/ways";
import { useEffect } from "react";
import { View } from "react-native";
import { WebView } from "react-native-webview";
import { canAttachStudioPage } from "../../lib/native/android-control";

// Hermes cannot read the IndexedDB owned by Studio's WebView. Read only the selected
// person's sample, on demand, in the same origin as StudioScreen.
const origin = canAttachStudioPage() ? "https://pages.t3plus.invalid" : "https://studio.t3.invalid";
const source = {
  baseUrl: origin + "/",
  html: `<!doctype html><meta charset="utf-8"><script>
    const send = value => window.ReactNativeWebView.postMessage(JSON.stringify(value));
    const request = indexedDB.open("sound-studio");
    request.onupgradeneeded = () => {
      request.onerror = () => send(null);
      request.transaction.abort();
    };
    request.onerror = () => send("failed");
    request.onsuccess = () => {
      const db = request.result;
      const read = db.transaction("kv").objectStore("kv").get("voices");
      db.close();
      read.onerror = () => send("failed");
      read.onsuccess = () => {
        const mine = (read.result ?? []).filter(v => !v.word && v.name.trim() === "אני");
        if (mine.length > 1) return send("ambiguous");
        const voice = mine[0];
        if (!voice) return send(null);
        const { id, name, x } = voice;
        const bytes = new Uint8Array(x.buffer, x.byteOffset, x.byteLength);
        let binary = "";
        for (let i = 0; i < bytes.length; i += 8192)
          binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
        send({ id, name, samples: btoa(binary) });
      };
    };
  </script>`,
};

export type VoiceRequest = {
  resolve: (voice: DictationReference | null) => void;
  reject: (error: Error) => void;
};

export function StudioVoiceReader({ request }: { readonly request: VoiceRequest }) {
  const fail = () => request.reject(new Error("לא הצלחתי לקרוא את הקול מהאולפן. נסה שוב."));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Bound the lifetime of an unresponsive WebView read.
  useEffect(() => {
    const timer = setTimeout(() => request.reject(new Error("אולפן הקול לא הגיב. נסה שוב.")), 8000);
    return () => clearTimeout(timer);
  }, [request]);
  return (
    <View
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      className="absolute size-px opacity-0"
    >
      <WebView
        source={source}
        allowFileAccess={false}
        mixedContentMode="never"
        originWhitelist={["*"]}
        onShouldStartLoadWithRequest={({ url }) => url.replace(/\/$/, "") === origin}
        onError={fail}
        onRenderProcessGone={fail}
        onContentProcessDidTerminate={fail}
        onMessage={({ nativeEvent }) => {
          if (nativeEvent.url.replace(/\/$/, "") !== origin) return;
          try {
            const value = JSON.parse(nativeEvent.data) as
              | { id: string; name: string; samples: string }
              | "ambiguous"
              | "failed"
              | null;
            if (!value) return request.resolve(null);
            if (value === "failed") return fail();
            if (value === "ambiguous") {
              return request.reject(new Error("יש כמה הקלטות בשם ״אני״. בחר אחת באולפן הקול."));
            }
            const bytes = Uint8Array.from(atob(value.samples), (c) => c.charCodeAt(0));
            // Not one `||` condition: React Compiler cannot lower it inside a `try`.
            if (!bytes.length) return fail();
            if (!value.id) return fail();
            if (value.name.trim() !== "אני") return fail();
            request.resolve({ id: value.id, name: value.name, x: new Float32Array(bytes.buffer) });
          } catch {
            fail();
          }
        }}
      />
    </View>
  );
}
