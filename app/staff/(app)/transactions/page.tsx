import { connection } from "next/server";
import { TransactionsPageClient } from "@/features/transactions/TransactionsPageClient";

export default async function TransactionsPage() {
  await connection();
  return <TransactionsPageClient commerceRemoteReadPilot />;
}
