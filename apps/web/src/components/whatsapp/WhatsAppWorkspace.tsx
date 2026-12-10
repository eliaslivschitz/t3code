import { useAtomValue } from "@effect/atom-react";
import { lazy, Suspense, useState } from "react";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment";

const WhatsAppPage = lazy(async () => ({
  default: (await import("./WhatsAppPage")).WhatsAppPage,
}));

export function WhatsAppWorkspace({ visible }: { visible: boolean }) {
  const environmentId = useAtomValue(localEnvironmentIdAtom);
  return <EnvironmentInbox key={environmentId} visible={visible} />;
}

function EnvironmentInbox({ visible }: { visible: boolean }) {
  const [visited, setVisited] = useState(visible);
  if (visible && !visited) setVisited(true);
  if (!visited && !visible) return null;
  return (
    <div hidden={!visible} className={visible ? "flex min-h-0 min-w-0 flex-1" : "hidden"}>
      <Suspense fallback={null}>
        <WhatsAppPage visible={visible} />
      </Suspense>
    </div>
  );
}
