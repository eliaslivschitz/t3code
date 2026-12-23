import { lazy, Suspense, useState } from "react";

const StudioPage = lazy(async () => ({
  default: (await import("./StudioPage")).StudioPage,
}));

/** Mounted on the first visit and kept after it: leaving the page must not stop a recording. */
export function StudioWorkspace({ visible }: { visible: boolean }) {
  const [visited, setVisited] = useState(visible);
  if (visible && !visited) setVisited(true);
  if (!visited) return null;
  return (
    <div hidden={!visible} className={visible ? "flex min-h-0 min-w-0 flex-1" : "hidden"}>
      <Suspense fallback={null}>
        <StudioPage visible={visible} />
      </Suspense>
    </div>
  );
}
