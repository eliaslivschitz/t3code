import { createFileRoute, redirect } from "@tanstack/react-router";

/** The address of the studio when it was only about sound. */
export const Route = createFileRoute("/_chat/sound-studio")({
  beforeLoad: () => {
    throw redirect({
      to: "/studio/{-$feature}",
      params: { feature: "sound" },
      replace: true,
    });
  },
});
