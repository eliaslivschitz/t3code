import type { LiveUiActionInfo, LiveUiControl } from "./liveControl.ts";

export type LiveScreenAction = LiveUiActionInfo & {
  run: (value?: string) => string | void | Promise<string | void>;
};

type Source = {
  environmentId: string;
  threadId: string;
  actions: () => readonly LiveScreenAction[];
};

/** A call survives navigation. Only the screen that advertised an action can execute it. */
export function createLiveScreenActions() {
  const sources = new Set<Source>();
  return {
    mount(source: Source) {
      sources.add(source);
      return () => {
        sources.delete(source);
      };
    },
    control(environmentId: string, threadId?: string): LiveUiControl {
      const listed = new Map<string, Source>();
      type Entry = { source: Source; action: LiveScreenAction };
      const current = (): Map<string, Entry> => {
        const found = new Map<string, Entry>();
        let selected: string | undefined;
        for (const source of sources) {
          if (
            source.environmentId !== environmentId ||
            (threadId !== undefined && threadId !== source.threadId)
          )
            continue;
          const actions = source.actions();
          if (!actions.length) continue;
          if (selected !== undefined && selected !== source.threadId) return new Map();
          selected = source.threadId;
          for (const action of actions) {
            if (found.has(action.id)) return new Map();
            found.set(action.id, { source, action });
          }
        }
        return found;
      };
      return {
        list() {
          listed.clear();
          return Array.from(current().values(), ({ source, action }) => {
            listed.set(action.id, source);
            const { id, description, value } = action;
            return { id, description, value };
          });
        },
        async run(id, value) {
          const entry = current().get(id);
          if (!entry || entry.source !== listed.get(id))
            throw new Error("Screen or action unavailable. Call list_ui_actions again.");
          return entry.action.run(value);
        },
      };
    },
  };
}
