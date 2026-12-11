import Link from "next/link";
import { connection } from "next/server";
import { TransactionsPageClient } from "@/features/transactions/TransactionsPageClient";
import { ProductsPageClient } from "@/features/products/ProductsPageClient";
import { ReceiptSearch } from "@/features/transactions/ReceiptSearch";

export default async function TransactionsPage({ searchParams }: { searchParams: Promise<{ view?: string; id?: string }> }) {
  await connection();
  const { view, id } = await searchParams;
  return <>
    <nav className="mb-3 flex flex-wrap gap-4">
      <Link href="/staff/transactions">正式收據搜尋</Link>
      <Link href="/staff/transactions?view=workspace">交易總覽與作廢</Link>
    </nav>
    {view === "workspace" || id ? <TransactionsPageClient commerceRemoteReadPilot /> : <ReceiptSearch />}
    <ProductsPageClient historyOnly />
  </>;
}
