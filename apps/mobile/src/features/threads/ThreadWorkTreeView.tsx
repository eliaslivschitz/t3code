import type { ThreadWorkTree } from "@t3tools/client-runtime/thread-overview";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";

const tones = {
  active: {
    icon: "circle.inset.filled",
    tint: "accent-adaptive-sky-600-400",
    text: "text-adaptive-sky-600-400",
  },
  waiting: { icon: "clock", tint: "accent-warning-foreground", text: "text-warning-foreground" },
  failed: {
    icon: "exclamationmark.triangle",
    tint: "accent-danger-foreground",
    text: "text-danger-foreground",
  },
  done: {
    icon: "checkmark.circle",
    tint: "accent-adaptive-emerald-700-300",
    text: "text-adaptive-emerald-700-300",
  },
  neutral: { icon: "circle", tint: "accent-icon-subtle", text: "text-foreground-muted" },
} as const;

const naturalDirection = { writingDirection: "auto" } as const;
const previewCount = 3;

export function ThreadWorkTreeView({ tree }: { tree: ThreadWorkTree }) {
  const tone = tones[tree.tone];
  return (
    <View className="gap-2">
      <View className="flex-row items-center gap-2">
        <SymbolView name="arrow.triangle.branch" size={20} tintColorClassName="accent-icon" />
        <Text accessibilityRole="header" className="flex-1 font-t3-bold text-base">
          {tree.title}
        </Text>
      </View>
      <View className="gap-1 rounded-xl bg-card-alt p-3">
        <View className="flex-row items-center gap-2">
          <SymbolView name={tone.icon} size={18} tintColorClassName={tone.tint} />
          <Text
            accessibilityLiveRegion="polite"
            className={cn("flex-1 font-t3-bold text-sm", tone.text)}
          >
            {tree.status}
          </Text>
        </View>
        {!!tree.detail && (
          <Text selectable style={naturalDirection} className="text-sm">
            {tree.detail}
          </Text>
        )}
        {!!tree.stats && <Text className="text-xs text-foreground-muted">{tree.stats}</Text>}
      </View>
      <View className="ms-2">
        {tree.branches.map((branch, index) => (
          <Branch
            key={branch.id}
            branch={branch}
            last={index === tree.branches.length - 1}
            tree={tree}
          />
        ))}
      </View>
      {!!tree.method && <Text className="text-xs text-foreground-muted">{tree.method}</Text>}
    </View>
  );
}

function Branch({
  branch,
  tree,
  last,
}: {
  branch: ThreadWorkTree["branches"][number];
  tree: ThreadWorkTree;
  last: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const tone = tones[branch.tone];
  const longText = branch.text.length > 120 || branch.text.includes("\n");
  const longDetail = branch.detail.length > 70 || branch.detail.includes("\n");
  const expandable = longText || longDetail || branch.children.length > 0;
  const children = !expanded
    ? []
    : showAll
      ? branch.children
      : branch.children.slice(0, previewCount);
  return (
    <View className="flex-row">
      <View className="w-3">
        <View className="h-4 border-b border-border" style={{ borderStartWidth: 1 }} />
        {!last && <View className="w-px flex-1 bg-border" />}
      </View>
      <View className="min-w-0 flex-1">
        <View className="flex-row gap-1.5">
          <View className="w-5 items-center pt-2">
            <SymbolView name={tone.icon} size={16} tintColorClassName={tone.tint} />
            {children.length > 0 && <View className="w-px flex-1 bg-border" />}
          </View>
          <Pressable
            disabled={!expandable}
            accessible={expandable}
            accessibilityRole={expandable ? "button" : undefined}
            accessibilityState={expandable ? { expanded } : undefined}
            accessibilityHint={expandable ? (expanded ? tree.less : tree.more) : undefined}
            onPress={() => setExpanded(!expanded)}
            className="min-h-11 min-w-0 flex-1 gap-0.5 rounded-lg py-1.5 active:bg-subtle"
          >
            <View className="flex-row items-center gap-1">
              <Text className={cn("flex-1 font-t3-bold text-xs", tone.text)}>{branch.label}</Text>
              {expandable && (
                <SymbolView
                  name={expanded ? "chevron.up" : "chevron.down"}
                  size={14}
                  tintColorClassName="accent-icon-subtle"
                />
              )}
            </View>
            {!!branch.text && (
              <Text
                selectable={expanded || !expandable}
                numberOfLines={!expanded && longText ? 3 : undefined}
                style={naturalDirection}
                className="text-sm"
              >
                {branch.text}
              </Text>
            )}
            {!!branch.detail && (
              <Text
                selectable={expanded || !expandable}
                numberOfLines={!expanded && longDetail ? 2 : undefined}
                style={naturalDirection}
                className="text-xs text-foreground-muted"
              >
                {branch.detail}
              </Text>
            )}
          </Pressable>
        </View>
        {children.length > 0 && (
          <View className="ms-2.5">
            {children.map((child, index) => (
              <Branch
                key={child.id}
                branch={child}
                last={index === children.length - 1}
                tree={tree}
              />
            ))}
            {branch.children.length > previewCount && (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: showAll }}
                onPress={() => setShowAll(!showAll)}
                className="min-h-11 flex-row items-center gap-2 rounded-lg px-2 active:bg-subtle"
              >
                <SymbolView
                  name={showAll ? "chevron.up" : "chevron.down"}
                  size={14}
                  tintColorClassName="accent-primary-text"
                />
                <Text className="flex-1 font-t3-medium text-sm text-primary-text">
                  {showAll ? tree.less : tree.more}
                </Text>
              </Pressable>
            )}
          </View>
        )}
      </View>
    </View>
  );
}
