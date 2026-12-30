import { requireOptionalNativeModule } from "expo";
import Constants from "expo-constants";
import type { ImagePickerAsset } from "expo-image-picker";
import { PermissionsAndroid, Platform, type Permission } from "react-native";
import { beginForegroundHandoff } from "../lib/foreground-handoff";

export type ComposerMediaItem = ImagePickerAsset & {
  readonly id: string;
  readonly type: "image" | "video";
};
export type ComposerMediaFilter = "all" | "screenshots" | "camera" | "whatsapp" | "videos";

interface MediaControls {
  listComposerMedia(
    filter: ComposerMediaFilter,
    includeVideos: boolean,
    beforeId: string | null,
  ): Promise<ComposerMediaItem[]>;
}

const variant = Constants.expoConfig?.extra?.appVariant;
const controls =
  Platform.OS === "android" &&
  Platform.Version >= 29 &&
  (variant === "plus" || variant === "lite" || variant === "development")
    ? requireOptionalNativeModule<MediaControls>("T3NativeControls")
    : null;
export const supportsComposerMedia = typeof controls?.listComposerMedia === "function";

export function listComposerMedia(...args: Parameters<MediaControls["listComposerMedia"]>) {
  if (!controls) throw new Error("MediaStore is unavailable.");
  return controls.listComposerMedia(...args);
}

export type MediaAccess = "full" | "limited" | "none" | "blocked";

export async function composerMediaAccess(
  includeVideos: boolean,
  request = false,
): Promise<MediaAccess> {
  const p = PermissionsAndroid.PERMISSIONS;
  const permissions: Permission[] =
    Number(Platform.Version) < 33
      ? [p.READ_EXTERNAL_STORAGE]
      : includeVideos
        ? [p.READ_MEDIA_IMAGES, p.READ_MEDIA_VIDEO]
        : [p.READ_MEDIA_IMAGES];
  const partial = Number(Platform.Version) >= 34 ? p.READ_MEDIA_VISUAL_USER_SELECTED : null;
  const all = partial ? [...permissions, partial] : permissions;
  const endHandoff = request ? beginForegroundHandoff() : undefined;
  try {
    const result = request ? await PermissionsAndroid.requestMultiple(all) : null;
    const grants = await Promise.all(all.map((permission) => PermissionsAndroid.check(permission)));
    if (grants.slice(0, permissions.length).every(Boolean)) return "full";
    if (grants.some(Boolean)) return "limited";
    return result &&
      permissions.every((key) => result[key] === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN)
      ? "blocked"
      : "none";
  } finally {
    endHandoff?.();
  }
}
