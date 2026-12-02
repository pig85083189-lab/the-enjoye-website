import { notFound } from "next/navigation";
import ConsultationNotificationHistory from "@/components/live-consultation/ConsultationNotificationHistory";
import { staffConsultationContext } from "@/lib/live-consultation/server";

export const dynamic = "force-dynamic";
export default async function NotificationsPage() {
  if (!(await staffConsultationContext())?.manager) notFound();
  return <ConsultationNotificationHistory />;
}
