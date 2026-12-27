import type { FilePreviewKind } from "@t3tools/shared/filePreview";

// Both attachment deep links carry only the ID in the path. Navigation may omit the query fields.
export function attachmentRouteMetadata(
  route: { readonly name?: string; readonly mimeType?: string; readonly sizeBytes?: string },
  draft?: { readonly name: string; readonly mimeType: string; readonly sizeBytes: number },
) {
  return {
    name: route.name?.trim() || draft?.name || "attachment",
    mimeType: route.mimeType?.trim() || draft?.mimeType || "application/octet-stream",
    sizeBytes: Number.parseInt(route.sizeBytes ?? "", 10) || draft?.sizeBytes || 0,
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
