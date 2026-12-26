import { Android, iOS } from "nitro-core";
import type { View } from "nitro-ui-renderer/hybrids";

export * from "#nitro/ScrollChromeView";

@iOS({ language: "swift", implementation: { className: "HybridScrollChromeView" } })
@Android({ language: "kotlin", implementation: { className: "HybridScrollChromeView" } })
export declare class ScrollChromeView extends View {
  public constructor();
  /** Vertical user drag in points, positive toward the end. Zero begins a new gesture. */
  setOnDrag(listener: ((delta: number) => void) | undefined): void;
}
