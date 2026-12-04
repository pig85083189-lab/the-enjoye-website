"use client";
import { Sparkles } from "lucide-react";
import { useOrganization } from "@/lib/tenant/OrganizationContext";
export default function SpecialActivitiesPage(){
 const {membership}=useOrganization();
 if(!membership || !["OWNER","MANAGER"].includes(membership.role))return <p className="text-secondary-text">您沒有此頁面的存取權限。</p>;
 return <section className="space-y-5"><header><h1 className="text-2xl font-semibold text-text">特殊活動設計</h1><p className="mt-1 text-sm text-secondary-text">管理會員專屬活動</p></header><div className="rounded-2xl border border-border bg-surface p-10 text-center"><Sparkles className="mx-auto mb-4 h-8 w-8 text-primary" aria-hidden/><h2 className="font-medium text-text">目前尚無活動</h2><p className="mt-2 text-sm text-secondary-text">活動建立與遊戲規則設定將於後續階段開放。</p></div></section>;
}
