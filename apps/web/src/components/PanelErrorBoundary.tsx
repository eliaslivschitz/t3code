import { T } from "gt-react";
import { type ReactNode, useState } from "react";

import { RenderErrorBoundary } from "./RenderErrorBoundary";
import { Button } from "./ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";

/** Keeps a panel's render error inside the panel, so the chat beside it goes on. */
export function PanelErrorBoundary({
  children,
  resetKey,
  shown = true,
}: {
  readonly children: ReactNode;
  /** What the panel shows; another tab or thread starts without the error. */
  readonly resetKey: string;
  /** False for a panel that stays mounted out of sight; its error takes no room. */
  readonly shown?: boolean;
}) {
  const [attempt, setAttempt] = useState(0);
  return (
    <RenderErrorBoundary
      resetKeys={[resetKey, attempt]}
      fallback={
        shown ? (
          <Empty size="compact" role="alert">
            <EmptyHeader>
              <EmptyTitle>
                <T>This panel stopped working</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>The rest of the app is fine. If trying again does not help, reload the app.</T>
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button variant="outline" size="sm" onClick={() => setAttempt((count) => count + 1)}>
                <T>Try again</T>
              </Button>
            </EmptyContent>
          </Empty>
        ) : null
      }
    >
      {children}
    </RenderErrorBoundary>
  );
}
