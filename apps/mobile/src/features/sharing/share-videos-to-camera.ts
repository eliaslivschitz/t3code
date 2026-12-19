import type { SharePayload } from "expo-sharing";

/** MP4-family containers: the computer stores every take as .mp4, so others would not play. */
const CAMERA_VIDEO_MIME_TYPES = new Set([
  "video/mp4",
  "video/quicktime",
  "video/3gpp",
  "video/x-m4v",
]);

export function isCameraVideoMimeType(mimeType: string) {
  return CAMERA_VIDEO_MIME_TYPES.has(mimeType.toLowerCase());
}

/** Only a share made of nothing but MP4-family videos may go to the camera library. */
export function isCameraImportableShare(payloads: ReadonlyArray<SharePayload>): boolean {
  return (
    payloads.length > 0 &&
    payloads.every(
      (payload) =>
        payload.shareType !== "text" &&
        payload.shareType !== "url" &&
        isCameraVideoMimeType(payload.mimeType ?? ""),
    )
  );
}

/** Same share, same take ids: a retried or replayed import finds the takes it already made. */
export function cameraImportTakeId(shareId: string, index: number): string {
  return `import-${shareId.replace(/[^A-Za-z0-9]/gu, "").slice(-40)}-${index}`;
}

/** The name to keep for a shared video: what the sender called it, else its URI's last segment. */
export function sharedVideoName(payload: SharePayload): string {
  if (payload.originalName) return payload.originalName;
  const segment =
    payload.value
      .replace(/[?#].*$/u, "")
      .split("/")
      .findLast((part) => part.length > 0) ?? "";
  try {
    return decodeURIComponent(segment) || "video";
  } catch {
    return segment || "video";
  }
}
