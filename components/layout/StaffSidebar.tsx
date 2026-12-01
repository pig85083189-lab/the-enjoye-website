"use client";
import { useConsultationUnread } from "@/components/live-consultation/ConsultationNotificationProvider";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, LogOut } from "lucide-react";
import { StaffNavLink } from "@/components/navigation/StaffNavLink";
import { OrgLocationSwitcher } from "@/components/navigation/OrgLocationSwitcher";
import { signOutStaff } from "@/lib/staff-auth/sign-out";
import {
  clusterGroupItems,
  getVisibleNavigationItems,
  groupNavigationItems,
} from "@/lib/navigation";
import { useOrganization } from "@/lib/tenant/OrganizationContext";
import { PLATFORM_NAME } from "@/lib/tenant/constants";
import { cn } from "@/lib/utils";

export function StaffSidebar({
  widthClass = "w-[232px]",
}: {
  /** Desktop rail width — Calendar workbench uses 254px to match the Day View reference. */
  widthClass?: string;
}) {
  const unread = useConsultationUnread();
  const { organization, membership, currentLocation } = useOrganization();
  const router = useRouter();
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({
    sales: true,
    crm: true,
    insights: true,
    team: true,
    system: true,
    finance: true,
  });

  const grouped = useMemo(() => {
    const items = getVisibleNavigationItems(membership?.role);
    return groupNavigationItems(items);
  }, [membership?.role]);

  const staffName = membership?.displayName ?? "美容師";

  return (
    <aside
      data-staff-sidebar
      className={cn(
        "hidden shrink-0 border-r border-border bg-surface min-[1200px]:flex min-[1200px]:flex-col",
        widthClass,
      )}
    >
      <div className="border-b border-border px-5 py-6">
        <p className="text-[11px] tracking-[0.18em] text-secondary-text">{PLATFORM_NAME}</p>
        <p className="mt-1 font-display text-lg tracking-[0.08em] text-primary">
          {organization.name}
        </p>
        <p className="mt-1 truncate text-xs text-secondary-text">
          {currentLocation?.name ?? "未選擇分店"}
        </p>
      </div>

      <nav className="flex flex-1 flex-col gap-4 overflow-y-auto p-3" aria-label="側邊導覽">
        {grouped.map(({ group, items }) => {
          if (group.unlabeled) {
            return (
              <ul key={group.id} className="space-y-1">
                {items.map((item) => {
                  const Icon = item.icon;
                  return (
                    <li key={item.id}>
                      <StaffNavLink
                        item={item}
                        className="flex min-h-11 items-center gap-3 rounded-2xl px-3 text-[15px] font-medium transition-colors"
                        activeClassName="bg-primary-light text-primary"
                        inactiveClassName="text-secondary-text hover:bg-[#FAF7F5] hover:text-text"
                      >
                        <Icon className="h-5 w-5" aria-hidden />
                        <span className="flex-1">{item.label}</span>{item.id==="live-consultations"&&unread>0&&<span aria-label={unread+" 則未讀諮詢"} className="rounded-full bg-red-600 px-2 py-0.5 text-[10px] text-white">{unread>99?"99+":unread}</span>}
                        {item.badge ? (
                          <span className="rounded-full bg-primary-light px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-primary">
                            {item.badge}
                          </span>
                        ) : null}
                        {item.status === "placeholder" || item.status === "future" ? (
                          <span className="text-[10px] font-medium uppercase tracking-wide text-secondary-text/80">
                            {item.status === "future" ? "Soon" : "預留"}
                          </span>
                        ) : null}
                      </StaffNavLink>
                    </li>
                  );
                })}
              </ul>
            );
          }

          const open = openGroups[group.id] ?? true;
          return (
            <div key={group.id}>
              <button
                type="button"
                className="flex min-h-11 w-full items-center justify-between rounded-xl px-3 text-left text-xs font-semibold tracking-wide text-secondary-text"
                aria-expanded={open}
                onClick={() =>
                  setOpenGroups((prev) => ({ ...prev, [group.id]: !open }))
                }
              >
                {group.label}
                <ChevronDown
                  className={cn("h-4 w-4 transition-transform", open ? "rotate-0" : "-rotate-90")}
                  aria-hidden
                />
              </button>
              {open ? (
                <ul className="mt-1 space-y-1">
                  {clusterGroupItems(items).map((entry) => {
                    if (entry.kind === "item") {
                      const item = entry.item;
                      const Icon = item.icon;
                      return (
                        <li key={item.id}>
                          <StaffNavLink
                            item={item}
                            className="flex min-h-11 items-center gap-3 rounded-2xl px-3 text-[14px] font-medium transition-colors"
                            activeClassName="bg-primary-light text-primary"
                            inactiveClassName="text-secondary-text hover:bg-[#FAF7F5] hover:text-text"
                          >
                            <Icon className="h-4 w-4" aria-hidden />
                            <span className="flex-1">{item.label}</span>{item.id==="live-consultations"&&unread>0&&<span aria-label={unread+" 則未讀諮詢"} className="rounded-full bg-red-600 px-2 py-0.5 text-[10px] text-white">{unread>99?"99+":unread}</span>}
                            {item.badge ? (
                              <span className="rounded-full bg-primary-light px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-primary">
                                {item.badge}
                              </span>
                            ) : null}
                          </StaffNavLink>
                        </li>
                      );
                    }
                    const clusterOpen = openGroups[entry.cluster.id] ?? true;
                    return (
                      <li key={entry.cluster.id}>
                        <button
                          type="button"
                          className="flex min-h-11 w-full items-center justify-between rounded-2xl px-3 text-left text-[14px] font-medium text-secondary-text hover:bg-[#FAF7F5] hover:text-text"
                          aria-expanded={clusterOpen}
                          onClick={() =>
                            setOpenGroups((prev) => ({
                              ...prev,
                              [entry.cluster.id]: !clusterOpen,
                            }))
                          }
                        >
                          <span>{entry.cluster.label}</span>
                          <ChevronDown
                            className={cn(
                              "h-4 w-4 transition-transform",
                              clusterOpen ? "rotate-0" : "-rotate-90",
                            )}
                            aria-hidden
                          />
                        </button>
                        {clusterOpen ? (
                          <ul className="mt-0.5 space-y-1 border-l border-border ml-4 pl-1">
                            {entry.cluster.items.map((child) => (
                              <li key={child.id}>
                                <StaffNavLink
                                  item={child}
                                  className="flex min-h-11 items-center rounded-2xl px-3 text-[13px] font-medium transition-colors"
                                  activeClassName="bg-primary-light text-primary"
                                  inactiveClassName="text-secondary-text hover:bg-[#FAF7F5] hover:text-text"
                                >
                                  {child.label}
                                </StaffNavLink>
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </div>
          );
        })}
      </nav>

      <div className="space-y-3 border-t border-border p-4">
        <OrgLocationSwitcher />
        <div className="rounded-2xl bg-primary-light/40 px-3 py-3">
          <p className="text-xs text-secondary-text">目前員工</p>
          <p className="mt-0.5 text-sm font-medium text-text">{staffName}</p>
          <p className="text-xs text-secondary-text">{membership?.role ?? "STAFF"}</p>
        </div>
        <button
          type="button"
          onClick={async () => {
            await signOutStaff();
            router.replace("/staff/login");
          }}
          className="flex min-h-11 items-center gap-2 rounded-2xl px-3 text-sm font-medium text-secondary-text transition-colors hover:bg-[#FAF7F5] hover:text-text"
        >
          <LogOut className="h-4 w-4" aria-hidden />
          登出
        </button>
      </div>
    </aside>
  );
}
