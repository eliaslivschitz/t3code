import type { BeadsState } from "@t3tools/contracts/beads";
import { useGT } from "gt-react-native";

export function useBeadsStateLabel() {
  const gt = useGT();
  return (state: BeadsState): string => {
    switch (state) {
      case "off":
        return gt`Off`;
      case "no-binary":
        return gt`bd not found`;
      case "not-initialized":
        return gt`No database yet`;
      case "embedded":
        return gt`Embedded mode`;
      case "stopped":
        return gt({ context: "process state" })`Idle`;
      case "starting":
        return gt`Starting…`;
      case "running":
        return gt({ context: "process state" })`Running`;
      case "failed":
        return gt({ context: "process state" })`Failed`;
    }
  };
}
