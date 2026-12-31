/* oxlint-disable t3code/no-mock-soup-in-tests -- the document body imports React Native and the native viewers, which only load on a device */
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vite-plus/test";

interface ShownPage {
  readonly uri?: string;
  readonly html?: string;
  readonly threadPage: {
    readonly page: { threadRef: object; fileRevision: string | undefined; active: boolean };
  };
}
const shown = vi.hoisted(() => ({ page: null as ShownPage | null }));
const interactions = vi.hoisted(() => ({ editing: false }));

vi.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
  Platform: { OS: "android" },
  UIManager: { hasViewManagerConfig: () => false },
  View: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
}));
vi.mock("@react-navigation/native", () => ({
  useFocusEffect: () => {},
  useIsFocused: () => true,
  useNavigation: () => ({}),
}));
vi.mock("../../state/entities", () => ({ useProject: () => null, useThreadShell: () => null }));
vi.mock("../threads/HtmlRenderWebView", () => ({
  HtmlRenderWebView: (props: ShownPage) => {
    shown.page = props;
    return null;
  },
}));
vi.mock("./useThreadPageInteractions", () => ({
  useThreadPageInteractions: () => ({
    state: null,
    editing: interactions.editing,
    onRequest: () => {},
  }),
}));
vi.mock("../../lib/native/android-control", () => ({
  dispatchAndroidVoiceTimelineAction: vi.fn(),
}));
vi.mock("../../components/ui/EmptyState", () => ({ EmptyState: () => null }));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: () => null }));
vi.mock("../../components/ui/useBarInset", () => ({
  useContentTopInset: () => 0,
  useUnadjustedBottomInset: () => 0,
}));
vi.mock("./RecordingPlayer", () => ({ RecordingPlayer: () => null }));
vi.mock("./AudioFilePreview", () => ({ AudioFilePreview: () => null }));
vi.mock("./DelimitedFilePreview", () => ({ DelimitedFilePreview: () => null }));
vi.mock("./EpubFilePreview", () => ({ EpubFilePreview: () => null }));
vi.mock("./FileMarkdownPreview", () => ({ FileMarkdownPreview: () => null }));
vi.mock("./FilePreviewFeedback", () => ({
  FilePreviewLoading: () => null,
  FilePreviewNotice: () => null,
}));
vi.mock("./SourceFileSurface", () => ({ SourceFileSurface: () => null }));
vi.mock("./WorkspaceFileWebPreview", () => ({ WorkspaceFileWebPreview: () => null }));

import { AttachmentDocumentBody, type LocalThreadPage } from "./AttachmentDocumentBody";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };

// The view is kept per page file, so the revision has to be that of the file on screen, not of the
// newest one the app knows about.
it("names the page file on screen, from the server or from the device", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  onTestFinished(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });
  let renames = 0;
  const show = (fileRevision: string | undefined, localPage: LocalThreadPage | null) =>
    act(() =>
      root.render(
        <AttachmentDocumentBody
          document={{
            kind: "html",
            activeMode: "html",
            uri: `https://server/page?sig=${fileRevision}`,
            fileRevision,
            content: null,
            table: null,
            error: null,
            errorMissing: false,
            needsText: false,
            refreshUrl: async () => null,
            retry: () => {},
            revision: 0,
          }}
          // The page's title follows the thread while a held page stays as it is.
          name={`Page ${(renames += 1)}`}
          environmentId={threadRef.environmentId}
          htmlRender
          threadPage
          threadPageOf={threadRef}
          localPage={localPage}
          localPageChecked
          nativeViewer={null}
          nativeError={null}
          onOpenNative={() => {}}
        />,
      ),
    );
  const file = () => ({ html: shown.page?.html, ...shown.page?.threadPage.page });

  show("r1", null);
  expect(file()).toEqual({ html: undefined, threadRef, fileRevision: "r1", active: true });
  // An older server names no revision, and its signed address says nothing about the file.
  show(undefined, null);
  expect(file()).toMatchObject({ fileRevision: undefined });

  show("r2", { html: "one", fileRevision: "r1" });
  expect(file()).toMatchObject({ html: "one", fileRevision: "r1" });
  interactions.editing = true;
  show("r2", { html: "two", fileRevision: "r2" });
  expect(file()).toMatchObject({ html: "one", fileRevision: "r1" });
  interactions.editing = false;
  show("r2", { html: "two", fileRevision: "r2" });
  expect(file()).toMatchObject({ html: "two", fileRevision: "r2" });
});
