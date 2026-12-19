import { useFocusEffect, useNavigation } from "@react-navigation/native";
import { Image } from "expo-image";
import { useGT } from "gt-react-native";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { formatBytes } from "../camera/cameraFormat";
import { nativeImageGen } from "./nativeImageGen";

const DEFAULT_STEPS = 20;
const DEFAULT_SEED = -1;

export function ImageGenScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const [modelsReady, setModelsReady] = useState<boolean | null>(null);
  const [prompt, setPrompt] = useState("");
  const [negativePrompt, setNegativePrompt] = useState("");
  const [showNegative, setShowNegative] = useState(false);
  const [busy, setBusy] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [installProgress, setInstallProgress] = useState<{
    bytesDone: number;
    bytesTotal: number;
    phase: string;
  } | null>(null);
  const [generateStep, setGenerateStep] = useState<{ step: number; totalSteps: number } | null>(
    null,
  );
  const [resultUri, setResultUri] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const showError = useCallback((cause: unknown) => {
    setError(cause instanceof Error ? cause.message : String(cause));
  }, []);

  const refreshStatus = useCallback(() => {
    if (!nativeImageGen) {
      setModelsReady(null);
      return;
    }
    void nativeImageGen
      .status()
      .then((status) => setModelsReady(status.modelsReady))
      .catch(showError);
  }, [showError]);

  useFocusEffect(
    useCallback(() => {
      refreshStatus();
    }, [refreshStatus]),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- native install progress events arrive outside React
  useEffect(() => {
    if (!nativeImageGen || !installing) return;
    const subscription = nativeImageGen.addListener("onInstallProgress", (progress) =>
      setInstallProgress(progress),
    );
    return () => subscription.remove();
  }, [installing]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- native generate progress events arrive outside React
  useEffect(() => {
    if (!nativeImageGen || !busy) return;
    const subscription = nativeImageGen.addListener("onGenerateProgress", (progress) =>
      setGenerateStep(progress),
    );
    return () => subscription.remove();
  }, [busy]);

  const downloadModels = () => {
    if (!nativeImageGen || installing) return;
    setError(null);
    setInstalling(true);
    setInstallProgress(null);
    void nativeImageGen
      .installModels()
      .then(() => {
        setModelsReady(true);
        setInstallProgress(null);
      })
      .catch(showError)
      .finally(() => setInstalling(false));
  };

  const generate = () => {
    const trimmed = prompt.trim();
    if (!nativeImageGen || busy || !modelsReady || !trimmed) return;
    setError(null);
    setResultUri(null);
    setGenerateStep(null);
    setBusy(true);
    void nativeImageGen
      .generate(trimmed, negativePrompt.trim(), DEFAULT_STEPS, DEFAULT_SEED)
      .then((result) => {
        setResultUri(result.uri);
        setGenerateStep(null);
      })
      .catch(showError)
      .finally(() => setBusy(false));
  };

  if (!nativeImageGen) {
    return (
      <View collapsable={false} className="flex-1 bg-sheet">
        <AppBar
          title={gt`Generate image`}
          onClose={() => navigation.goBack()}
          closeAccessibilityLabel={gt`Close generate image`}
        />
        <View className="flex-1 items-center justify-center px-6">
          <AppText className="text-center text-foreground-muted">
            {gt`Image generation runs on the Galaxy Z Fold 8 only.`}
          </AppText>
        </View>
      </View>
    );
  }

  const statusLoading = modelsReady === null;
  const canGenerate = modelsReady === true && prompt.trim().length > 0 && !busy && !installing;
  const installPhase =
    installProgress?.phase === "download-qnn-zip"
      ? gt`Downloading models`
      : installProgress?.phase === "extract"
        ? gt`Unpacking models`
        : installProgress?.phase === "download-vocab" ||
            installProgress?.phase === "download-merges"
          ? gt`Downloading tokenizer`
          : gt`Downloading…`;

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <AppBar
        title={gt`Generate image`}
        onClose={() => navigation.goBack()}
        closeAccessibilityLabel={gt`Close generate image`}
      />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerStyle={{
          paddingBottom: Math.max(insets.bottom, 18) + 18,
          paddingHorizontal: 20,
          paddingTop: 16,
        }}
      >
        <View collapsable={false} className="gap-5">
          {error ? <AppText className="text-sm text-danger">{error}</AppText> : null}

          {statusLoading ? (
            <View className="items-center py-6">
              <ActivityIndicator />
            </View>
          ) : modelsReady === false ? (
            <View className="gap-3">
              <Button
                tone="primary"
                fullWidth
                label={gt`Download models (~876 MB)`}
                loading={installing}
                disabled={installing}
                onPress={downloadModels}
              />
              {installProgress && installProgress.bytesTotal > 0 ? (
                <AppText className="text-center text-sm text-foreground-muted">
                  {`${installPhase} · ${formatBytes(installProgress.bytesDone)} / ${formatBytes(installProgress.bytesTotal)}`}
                </AppText>
              ) : installing ? (
                <AppText className="text-center text-sm text-foreground-muted">
                  {gt`Downloading…`}
                </AppText>
              ) : null}
            </View>
          ) : (
            <>
              <View className="gap-2">
                <AppText className="text-sm font-t3-medium text-foreground-muted">
                  {gt`Prompt`}
                </AppText>
                <AppTextInput
                  multiline
                  numberOfLines={4}
                  value={prompt}
                  onChangeText={setPrompt}
                  placeholder={gt`Describe the image you want…`}
                  editable={!busy}
                  className="min-h-24 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                />
              </View>

              {showNegative ? (
                <View className="gap-2">
                  <AppText className="text-sm font-t3-medium text-foreground-muted">
                    {gt`Negative prompt`}
                  </AppText>
                  <AppTextInput
                    multiline
                    numberOfLines={3}
                    value={negativePrompt}
                    onChangeText={setNegativePrompt}
                    placeholder={gt`What to avoid…`}
                    editable={!busy}
                    className="min-h-20 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                  />
                </View>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setShowNegative(true)}
                  disabled={busy}
                  className="self-start active:opacity-70"
                >
                  <AppText className="text-sm text-primary-text">{gt`Add negative prompt`}</AppText>
                </Pressable>
              )}

              <Button
                tone="primary"
                fullWidth
                label={gt`Generate`}
                loading={busy}
                disabled={!canGenerate}
                onPress={generate}
              />

              {busy && generateStep ? (
                <AppText className="text-center text-sm text-foreground-muted">
                  {gt`Step ${{ step: generateStep.step }} of ${{ total: generateStep.totalSteps }}`}
                </AppText>
              ) : null}

              {resultUri ? (
                <Image
                  source={{ uri: resultUri }}
                  accessibilityLabel={gt`Generated image`}
                  className="aspect-square w-full rounded-xl bg-subtle"
                  contentFit="contain"
                />
              ) : null}
            </>
          )}
        </View>
      </ScrollView>
    </View>
  );
}
