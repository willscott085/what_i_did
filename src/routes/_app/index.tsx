import { createFileRoute, redirect } from "@tanstack/react-router";
import { getToday } from "~/utils/today";

export const Route = createFileRoute("/_app/")({
  beforeLoad: () => {
    throw redirect({ to: "/day/$date", params: { date: getToday() } });
  },
});
