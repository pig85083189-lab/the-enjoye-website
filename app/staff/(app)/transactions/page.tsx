import Link from "next/link";
import { connection } from "next/server";
import { TransactionsPageClient } from "@/features/transactions/TransactionsPageClient";
import { ProductsPageClient } from "@/features/products/ProductsPageClient";
import { ReceiptSearch } from "@/features/transactions/ReceiptSearch";
import { TicketRecords } from "@/features/transactions/TicketRecords";

export default async function TransactionsPage({ searchParams }: { searchParams: Promise<{ view?: string; id?: string }> }) {
  await connection();
  const { view, id } = await searchParams;
  const isTickets = view === "tickets";
  const isWorkspace = !isTickets && (view === "workspace" || Boolean(id));
  const tabClass = (active: boolean) =>
    active
      ? "rounded-full bg-primary px-4 py-2 text-sm font-medium text-white hover:bg-[#b9686c]"
      : "rounded-full border border-border bg-surface px-4 py-2 text-sm font-medium text-secondary-text hover:bg-primary-light/60 hover:text-text";
  return <>
    <nav className="mb-3 flex flex-wrap gap-2" aria-label="交易檢視">
      <Link href="/staff/transactions" className={tabClass(!isWorkspace && !isTickets)} aria-current={!isWorkspace && !isTickets ? "page" : undefined}>正式收據搜尋</Link>
      <Link href="/staff/transactions?view=workspace" className={tabClass(isWorkspace)} aria-current={isWorkspace ? "page" : undefined}>交易總覽與作廢</Link>
      <Link href="/staff/transactions?view=tickets" className={tabClass(isTickets)} aria-current={isTickets ? "page" : undefined}>票券紀錄</Link>
    </nav>
    {isTickets ? <TicketRecords /> : isWorkspace ? <TransactionsPageClient commerceRemoteReadPilot /> : <ReceiptSearch />}
    {isTickets ? null : <ProductsPageClient historyOnly />}
  </>;
}
