import { ProjectDirectory } from "./projects/ProjectDirectory";
import { SidebarInset } from "./ui/sidebar";

export function NoActiveThreadState() {
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <ProjectDirectory />
    </SidebarInset>
  );
}
