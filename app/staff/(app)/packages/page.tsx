import { PackagesPageClient } from "@/features/packages/PackagesPageClient";

export default async function PackagesPage({searchParams}: {searchParams:Promise<{refundReceipt?:string|string[]}>}) {
  const {refundReceipt}=await searchParams;
  return <PackagesPageClient initialRefundReceipt={typeof refundReceipt==="string" && refundReceipt.length<=128 ? refundReceipt : undefined} />;
}
