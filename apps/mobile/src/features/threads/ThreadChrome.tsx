import type { ReactNode } from "react";

export interface ThreadChromeProps {
  readonly header: ReactNode;
  readonly threadKey: string | null;
  /** The studio covers the conversation and needs the whole height under the header. */
  readonly studioOpen: boolean;
  /** A question takes its room from the conversation, so what is under it must stay put. */
  readonly questionOpen: boolean;
  readonly children: ReactNode;
}

export function ThreadChrome(props: ThreadChromeProps) {
  return (
    <>
      {props.header}
      {props.children}
    </>
  );
}
