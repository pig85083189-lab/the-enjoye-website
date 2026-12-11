import { connection } from "next/server";
import { TransactionsPageClient } from "@/features/transactions/TransactionsPageClient";
import { ProductsPageClient } from "@/features/products/ProductsPageClient";

export default async function TransactionsPage() {
  await connection();
  return <>
    <TransactionsPageClient commerceRemoteReadPilot />
    <ProductsPageClient historyOnly />
  </>;
}
