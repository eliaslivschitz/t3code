import type { FilePreviewKind } from "@t3tools/shared/filePreview";

// Repeated deep-link query keys arrive as arrays. Only a single value identifies the file.
function queryString(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

export function attachmentRouteMetadata(
  route: { readonly name?: unknown; readonly mimeType?: unknown; readonly sizeBytes?: unknown },
  draft?: { readonly name: string; readonly mimeType: string; readonly sizeBytes: number },
) {
  const size = queryString(route.sizeBytes);
  const sizeBytes = /^\d+$/.test(size) ? Number(size) : 0;
  return {
    name: queryString(route.name) || draft?.name || "attachment",
    mimeType: queryString(route.mimeType) || draft?.mimeType || "application/octet-stream",
    sizeBytes:
      Number.isSafeInteger(sizeBytes) && sizeBytes > 0 ? sizeBytes : (draft?.sizeBytes ?? 0),
  };
}

export function attachmentDocumentPresentation(input: {
  kind: FilePreviewKind;
  hasTable: boolean;
  hasEnvironment: boolean;
  rendered: boolean;
}) {
  const renderedMode = input.hasTable
    ? "table"
    : input.kind === "markdown" && input.hasEnvironment
      ? "markdown"
      : input.kind === "html"
        ? "html"
        : null;
  return {
    renderedMode,
    activeMode: input.rendered && renderedMode !== null ? renderedMode : "source",
  } as const;
}
