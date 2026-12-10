import { HomeProjectPicker } from "./home/HomeProjectPicker";
import { SidebarInset } from "./ui/sidebar";

export function NoActiveThreadState() {
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <HomeProjectPicker />
    </SidebarInset>
  );
}
