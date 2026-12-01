import type { Metadata } from "next";
import StaffConsultationCenter from "@/components/live-consultation/StaffConsultationCenter";
export const metadata: Metadata = { title: "即時諮詢 | Beauty OS" };
export const dynamic = "force-dynamic";
export default function StaffConsultationPage() { return <StaffConsultationCenter />; }
