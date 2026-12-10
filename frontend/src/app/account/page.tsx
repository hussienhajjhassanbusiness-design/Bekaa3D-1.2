import { redirect } from "next/navigation";

// A static server redirect: /account has no content of its own and lands on
// Orders, what customers come for. AccountLayout (ProtectedRoute) owns auth.
export default function AccountIndexPage() {
  redirect("/account/orders");
}
