import { connection } from "next/server";
import { CustomerConfirmationsPageClient } from "@/features/finance/CustomerConfirmationsPageClient";

export default async function CustomerConfirmationsPage() {
  await connection();
  return <CustomerConfirmationsPageClient />;
}
