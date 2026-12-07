import { useAtom } from "@effect/atom-react";
import {
  createTopGitEnvironmentAtoms,
  type TopGitTitleMode,
} from "@t3tools/client-runtime/state/top-git";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";

export const topGitEnvironment = createTopGitEnvironmentAtoms(connectionAtomRuntime);

export const topGitTitleModeAtom = Atom.make<TopGitTitleMode>("original");

export function useTopGitTitleMode(): {
  readonly mode: TopGitTitleMode;
  readonly setMode: (next: TopGitTitleMode) => void;
  readonly toggle: () => void;
} {
  const [mode, setMode] = useAtom(topGitTitleModeAtom);
  return {
    mode,
    setMode,
    toggle: () => setMode(mode === "original" ? "concise" : "original"),
  };
}
