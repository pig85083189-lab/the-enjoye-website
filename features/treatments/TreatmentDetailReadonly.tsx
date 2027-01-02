"use client";

import Link from "next/link";
import { useMemo } from "react";
import { ArrowLeft } from "lucide-react";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { getServiceById } from "@/data/mock-services";
import { useTreatmentCustomerIdentity } from "@/features/treatments/use-treatment-customer-identity";
import { useTreatmentRemoteDetail } from "@/features/treatments/use-treatment-remote-read";
import { localTreatmentRepository } from "@/lib/repositories/local-treatment-repository";
import { useCrmJson, useIsClient } from "@/lib/repositories/use-crm-store";
import { getMembership } from "@/lib/tenant/organization-store";
import { useOrganization } from "@/lib/tenant/OrganizationContext";
import {
  resolveCanonicalServiceDisplayName,
  resolveCanonicalStaffDisplayName,
} from "@/lib/treatments/treatment-display";
import type { TreatmentDraft } from "@/types/treatment";

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

interface TreatmentDetailReadonlyProps {
  treatmentId: string;
  customerRemoteReadPilot?: boolean;
  treatmentRemoteReadPilot?: boolean;
}

export function TreatmentDetailReadonly({
  treatmentId,
  customerRemoteReadPilot = false,
  treatmentRemoteReadPilot = false,
}: TreatmentDetailReadonlyProps) {
  const isClient = useIsClient();
  const { organization, membership } = useOrganization();
  const localTreatment = useCrmJson(
    () =>
      treatmentRemoteReadPilot
        ? null
        : localTreatmentRepository.getById({
            organizationId: organization.id,
            id: treatmentId,
          }) ?? null,
    null as TreatmentDraft | null,
  );
  const remoteTreatment = useTreatmentRemoteDetail(
    organization.id,
    treatmentId,
    treatmentRemoteReadPilot,
  );
  const treatment = treatmentRemoteReadPilot
    ? remoteTreatment.status === "data"
      ? remoteTreatment.value
      : null
    : localTreatment;

  const service = useMemo(
    () => (treatment ? getServiceById(treatment.serviceId, organization.id) : undefined),
    [treatment, organization.id],
  );
  const serviceName = resolveCanonicalServiceDisplayName({
    serviceId: treatment?.serviceId ?? "",
    catalogName: service?.name,
  });
  const staffName = resolveCanonicalStaffDisplayName({
    staffId: treatment?.staffId ?? "",
    rosterName: treatment
      ? getMembership(organization.id, treatment.staffId)?.displayName
      : membership?.displayName,
  });
  const customerIdentity = useTreatmentCustomerIdentity({
    organizationId: organization.id,
    customerId: treatment?.customerId ?? "",
    customerRemoteReadPilot,
  });
  const customer =
    customerIdentity.status === "ready" ? customerIdentity.customer : undefined;

  if (!isClient || (treatmentRemoteReadPilot && remoteTreatment.status === "loading")) {
    return <div className="h-40 animate-pulse rounded-2xl bg-primary-light/40" />;
  }

  if (treatmentRemoteReadPilot && remoteTreatment.status === "error") {
    return (
      <Card padding="lg" className="text-center">
        <p className="text-[15px] font-medium text-text">找不到此療程紀錄</p>
        <p className="mt-2 text-sm text-secondary-text">
          請稍後再試。
        </p>
      </Card>
    );
  }

  if (!treatment) {
    return (
      <Card padding="lg" className="text-center">
        <p className="text-[15px] font-medium text-text">找不到此療程紀錄</p>
        <p className="mt-2 text-sm text-secondary-text">
          此紀錄不屬於目前店家，或資料不存在。
        </p>
        <Link href="/staff/customers" className="mt-3 inline-flex min-h-11 items-center text-primary">
          返回客戶管理
        </Link>
      </Card>
    );
  }

  return (
    <div
      className="mx-auto max-w-3xl space-y-5"
      data-customer-identity-source={
        customerRemoteReadPilot ? "remote-pilot" : "local"
      }
      data-treatment-record-source={treatmentRemoteReadPilot ? "remote-pilot" : "local"}
    >
      <Link
        href={customer ? `/staff/customers/${customer.id}` : "/staff/customers"}
        className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-secondary-text"
      >
        <ArrowLeft className="h-4 w-4" />
        {customer ? `返回 ${customer.name}` : "返回客戶管理"}
      </Link>

      <Card padding="lg">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-sm text-secondary-text">療程紀錄</p>
            <h1 className="mt-1 text-2xl font-semibold text-text">
              {serviceName}
            </h1>
            <p className="mt-2 text-[15px] text-secondary-text">
              {formatDateTime(treatment.updatedAt)}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Badge tone={treatment.status === "completed" ? "success" : "warning"}>
              {treatment.status === "completed" ? "已完成" : "待填紀錄"}
            </Badge>
            {treatment.appointmentId ? (
              <Link
                href={`/staff/treatments/new?customer=${treatment.customerId}&appointment=${treatment.appointmentId}`}
                className="inline-flex min-h-11 items-center rounded-2xl bg-primary px-4 text-sm font-medium text-white"
              >
                {treatment.status === "completed" ? "編輯紀錄" : "填寫療程紀錄"}
              </Link>
            ) : null}
          </div>
        </div>

        <dl className="mt-6 grid gap-4 sm:grid-cols-2">
          <div>
            <dt className="text-sm text-secondary-text">客戶</dt>
            <dd className="mt-1 font-medium text-text">{customer?.name ?? treatment.customerId}</dd>
          </div>
          <div>
            <dt className="text-sm text-secondary-text">美容師</dt>
            <dd className="mt-1 font-medium text-text">
              {staffName}
            </dd>
          </div>
          <div>
            <dt className="text-sm text-secondary-text">模式</dt>
            <dd className="mt-1 font-medium text-text">
              {treatment.mode === "QUICK" ? "快速紀錄" : "標準流程"}
            </dd>
          </div>
          <div>
            <dt className="text-sm text-secondary-text">操作時間</dt>
            <dd className="mt-1 font-medium text-text">{formatDateTime(treatment.updatedAt)}</dd>
          </div>
        </dl>
      </Card>

      <Card padding="lg" className="space-y-3">
        <h2 className="text-base font-semibold text-text">評估摘要</h2>
        <p className="text-[15px] text-text">
          關注：{treatment.assessment.concerns.join("、") || "—"}
        </p>
        {treatment.assessment.clientFocus ? (
          <p className="text-[15px] text-secondary-text">{treatment.assessment.clientFocus}</p>
        ) : null}
      </Card>

      <Card padding="lg" className="space-y-3">
        <h2 className="text-base font-semibold text-text">操作與產品</h2>
        <p className="text-[15px] text-text">操作：{treatment.operations.join("、") || "—"}</p>
        <p className="text-[15px] text-text">產品：{treatment.products.join("、") || "—"}</p>
        <p className="text-[15px] text-text">
          重點部位：
          {treatment.suggestedTrackingAreas.join("、") ||
            treatment.bodyMarkers.map((m) => m.area).join("、") ||
            "—"}
        </p>
      </Card>

      <Card padding="lg" className="space-y-3">
        <h2 className="text-base font-semibold text-text">專業摘要</h2>
        <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-text">
          {treatment.professionalNote || "—"}
        </p>
        <p className="text-[15px] text-secondary-text">
          客戶感受：{treatment.clientFeeling || "—"}
        </p>
      </Card>

      <Card padding="lg" className="space-y-3">
        <h2 className="text-base font-semibold text-text">Follow Up</h2>
        <p className="text-[15px] text-text">
          {treatment.followUp.tags.join("、") || "—"}
        </p>
        {treatment.followUp.note ? (
          <p className="text-[15px] text-secondary-text">{treatment.followUp.note}</p>
        ) : null}
        {treatment.followUp.suggestedDate ? (
          <p className="text-sm text-secondary-text">
            建議回訪：{treatment.followUp.suggestedDate}
          </p>
        ) : null}
      </Card>

    </div>
  );
}
