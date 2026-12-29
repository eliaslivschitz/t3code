import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  createTopGitEnvironmentAtoms,
  type TopGitTitleMode,
} from "@t3tools/client-runtime/state/top-git";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { use } from "react";

import { connectionAtomRuntime } from "../connection/runtime";
import { mobilePreferencesAtom, saveMobilePreferences } from "./preferences";

export const topGitEnvironment = createTopGitEnvironmentAtoms(connectionAtomRuntime);

export function useTopGitTitleMode(): {
  readonly mode: TopGitTitleMode;
  readonly setMode: (next: TopGitTitleMode) => void;
  readonly toggle: () => void;
} {
  const registry = use(RegistryContext);
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const mode: TopGitTitleMode = AsyncResult.isSuccess(preferencesResult)
    ? (preferencesResult.value.topGitTitleMode ?? "original")
    : "original";
  const setMode = (next: TopGitTitleMode) => {
    void runAtomCommand(registry, saveMobilePreferences, { topGitTitleMode: next });
  };
  return {
    mode,
    setMode,
    toggle: () => setMode(mode === "original" ? "concise" : "original"),
  };
}
