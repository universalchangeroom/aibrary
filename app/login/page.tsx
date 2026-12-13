import { redirect } from "next/navigation";

/** Auth removed — open mode. */
export default function LoginPage() {
  redirect("/feed");
}
