import { redirect } from "next/navigation";

// 票券核銷已搬進結帳流程，紀錄改看交易紀錄裡的「票券紀錄」。
export default function TicketCheckoutPage() {
  redirect("/staff/transactions?view=tickets");
}
