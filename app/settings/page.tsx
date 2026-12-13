import { redirect } from "next/navigation";

/** Auth removed — open mode. */
export default function SettingsPage() {
  redirect("/feed");
}
