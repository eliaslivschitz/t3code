import { useGT } from "gt-react-native";

import type { AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import type { useAttachmentDocument } from "../../lib/attachmentDocument";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";

/** What the reader can do with the file on screen: how it is shown, copying, sharing, opening. */
export function useAttachmentFileMenu(
  document: ReturnType<typeof useAttachmentDocument>,
  options: {
    readonly onOpenViewer: () => void;
    /** Rows between the view modes and the file's own actions. */
    readonly rows?: ReadonlyArray<AppBarMenuItem>;
    readonly onRemoveFromDraft?: (() => void) | undefined;
  },
): AppBarMenu {
  const gt = useGT();
  const { appearance, setCodeWordBreak } = useAppearancePreferences();
  const { uri, content, renderedMode, activeMode, setRendered, share, sharing } = document;
  const items: AppBarMenuItem[] = [];
  if (renderedMode)
    items.push({
      id: "modes",
      inline: true,
      items: [
        {
          id: "preview",
          title:
            renderedMode === "table"
              ? gt({ context: "file view mode" })`Table`
              : gt({ context: "file view mode" })`Preview`,
          icon: renderedMode === "table" ? "tablecells" : "eye",
          selected: activeMode !== "source",
          onPress: () => setRendered(true),
        },
        {
          id: "source",
          title: gt({ context: "file view mode, raw source text" })`Source`,
          icon: "doc.text",
          selected: activeMode === "source",
          onPress: () => setRendered(false),
        },
      ],
    });
  items.push(...(options.rows ?? []));
  if (content && activeMode === "source")
    items.push({
      id: "word-wrap",
      title: appearance.codeWordBreak ? gt`Disable word wrap` : gt`Enable word wrap`,
      icon: "text.alignleft",
      onPress: () => setCodeWordBreak(!appearance.codeWordBreak),
    });
  if (content)
    items.push({
      id: "copy",
      title: content.truncated ? gt`Copy preview` : gt`Copy contents`,
      icon: "doc.on.doc",
      onPress: () => copyTextWithHaptic(content.text),
    });
  if (uri)
    items.push(
      {
        id: "share",
        title: sharing ? gt`Opening share sheet…` : gt`Save or share`,
        icon: "square.and.arrow.up",
        onPress: () => void share(),
      },
      {
        id: "open-viewer",
        title: gt`Open in file viewer`,
        icon: "arrow.up.left.and.arrow.down.right",
        onPress: options.onOpenViewer,
      },
    );
  if (options.onRemoveFromDraft)
    items.push({
      id: "remove",
      title: gt`Remove from draft`,
      icon: "trash",
      destructive: true,
      onPress: options.onRemoveFromDraft,
    });
  return { title: gt`File actions`, icon: "ellipsis", items };
}
