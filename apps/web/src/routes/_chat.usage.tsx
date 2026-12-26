import { createFileRoute } from "@tanstack/react-router";

import { UsagePage } from "../components/usage/UsagePage";
import { parseUsageSearch } from "../components/usage/usageSearch";

export const Route = createFileRoute("/_chat/usage")({
  validateSearch: parseUsageSearch,
  component: UsagePage,
});
