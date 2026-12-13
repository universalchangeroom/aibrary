import { redirect } from "next/navigation";

/** Auth removed — open mode. */
export default function DashboardSettingsPage() {
  redirect("/feed");
}