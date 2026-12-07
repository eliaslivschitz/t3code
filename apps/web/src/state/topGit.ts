import { useAtom } from "@effect/atom-react";
import {
  createTopGitEnvironmentAtoms,
  type TopGitTitleMode,
} from "@t3tools/client-runtime/state/top-git";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";

const TOP_GIT_TITLE_MODE_STORAGE_KEY = "t3.topGit.titleMode";

function readInitialTitleMode(): TopGitTitleMode {
  try {
    const saved = window.localStorage.getItem(TOP_GIT_TITLE_MODE_STORAGE_KEY);
    return saved === "concise" ? "concise" : "original";
  } catch {
    return "original";
  }
}

export const topGitEnvironment = createTopGitEnvironmentAtoms(connectionAtomRuntime);

export const topGitTitleModeAtom = Atom.make<TopGitTitleMode>(readInitialTitleMode());

export function useTopGitTitleMode(): {
  readonly mode: TopGitTitleMode;
  readonly setMode: (next: TopGitTitleMode) => void;
  readonly toggle: () => void;
} {
  const [mode, setRawMode] = useAtom(topGitTitleModeAtom);
  const setMode = (next: TopGitTitleMode) => {
    setRawMode(next);
    try {
      window.localStorage.setItem(TOP_GIT_TITLE_MODE_STORAGE_KEY, next);
    } catch {
      // Ignore storage quota or private-mode failures.
    }
  };
  return {
    mode,
    setMode,
    toggle: () => setMode(mode === "original" ? "concise" : "original"),
  };
}
