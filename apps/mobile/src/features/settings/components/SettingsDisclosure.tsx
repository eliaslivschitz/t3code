import { useState, type ReactNode } from "react";
import { useResolveClassNames } from "uniwind";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { ListRowLayout, type ListRowContentProps } from "../../../components/ui/ListRowLayout";
import { RowPressable } from "../../../components/ui/RowPressable";

/** A row that opens the rows under it in place, for settings few people need every day. */
export function SettingsDisclosure({
  children,
  ...row
}: Pick<ListRowContentProps, "icon" | "label" | "description" | "detail"> & {
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const rippleStyle = useResolveClassNames("bg-subtle-strong");
  return (
    <>
      <RowPressable
        accessibilityRole="button"
        accessibilityLabel={[row.label, row.description, row.detail].filter(Boolean).join(", ")}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        android_ripple={{ color: rippleStyle.backgroundColor }}
        className="bg-grouped-card"
      >
        <ListRowLayout
          {...row}
          accessory={
            <SymbolView
              name={open ? "chevron.up" : "chevron.down"}
              size={16}
              tintColorClassName="accent-chevron"
              type="monochrome"
              weight="semibold"
            />
          }
        />
      </RowPressable>
      {open ? children : null}
    </>
  );
}
