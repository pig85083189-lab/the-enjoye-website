"use client";

import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { ConsultationNotificationProvider } from "@/components/live-consultation/ConsultationNotificationProvider";
import { Menu } from "lucide-react";
import { BottomNavigation } from "@/components/layout/BottomNavigation";
import { StaffNavDrawer } from "@/components/layout/StaffNavDrawer";
import { StaffSidebar } from "@/components/layout/StaffSidebar";
import { DevTenantSwitcher } from "@/components/dev/DevTenantSwitcher";
import { LeaveGuardProvider } from "@/features/treatments/LeaveGuard";
import {
  getStaffAuthSnapshot,
  subscribeStaffAuth,
  type StaffAuthUser,
} from "@/lib/staff-auth/session";
import { OrganizationProvider, useOrganization } from "@/lib/tenant/OrganizationContext";
import { cn } from "@/lib/utils";
import { isCustomerProfileWorkbenchPath } from "@/lib/customers/customer-360";

interface StaffShellProps {
  children: ReactNode;
  initialUser: StaffAuthUser | null;
}

function StaffShellChrome({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { organization, currentLocation, membership } = useOrganization();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const isTreatmentWorkspace = pathname.startsWith("/staff/treatments/");
  const isTreatmentsListWorkbench =
    pathname === "/staff/treatments" || pathname === "/staff/treatments/";
  const isCalendarSurface =
    pathname.startsWith("/staff/calendar") || pathname.startsWith("/staff/appointments");
  const isTodayWorkbench = pathname.startsWith("/staff/today");
  const isCustomersWorkbench =
    pathname === "/staff/customers" || pathname === "/staff/customers/";
  const isCustomerProfileWorkbench = isCustomerProfileWorkbenchPath(pathname);
  const isCheckoutWorkbench =
    pathname === "/staff/checkout" || pathname === "/staff/checkout/";
  const isStoredValueWorkbench =
    pathname === "/staff/stored-value" || pathname === "/staff/stored-value/";
  const isPackagesWorkbench =
    pathname === "/staff/packages" || pathname.startsWith("/staff/packages/");
  const isTransactionsWorkbench =
    pathname === "/staff/transactions" || pathname === "/staff/transactions/";
  const isProductsWorkbench =
    pathname === "/staff/products" || pathname === "/staff/products/";
  const isServicesWorkbench =
    pathname === "/staff/services" || pathname === "/staff/services/";
  const isFollowUpsWorkbench =
    pathname === "/staff/follow-ups" || pathname === "/staff/follow-ups/";
  const isReportsWorkbench =
    pathname === "/staff/reports" || pathname === "/staff/reports/";
  const isFinanceWorkbench = pathname.startsWith("/staff/finance");
  const isStaffWorkbench =
    pathname === "/staff/staff" || pathname === "/staff/staff/";
  const isSettingsWorkbench = pathname.startsWith("/staff/settings");
  const isLineAutomationsWorkbench = pathname.startsWith("/staff/line/automations");
  const useWideContent =
    isTreatmentWorkspace ||
    isTreatmentsListWorkbench ||
    isCalendarSurface ||
    isTodayWorkbench ||
    isCustomersWorkbench ||
    isCustomerProfileWorkbench ||
    isCheckoutWorkbench ||
    isStoredValueWorkbench ||
    isPackagesWorkbench ||
    isTransactionsWorkbench ||
    isProductsWorkbench ||
    isServicesWorkbench ||
    isFollowUpsWorkbench ||
    isReportsWorkbench ||
    isFinanceWorkbench ||
    isStaffWorkbench ||
    isSettingsWorkbench ||
    isLineAutomationsWorkbench;

  return (
    <div
      className={cn(
        "flex bg-background",
        isCalendarSurface
          ? "min-h-screen min-[1200px]:h-dvh min-[1200px]:overflow-hidden"
          : "min-h-screen",
      )}
    >
      <StaffSidebar
        widthClass={isCalendarSurface ? "w-[254px]" : "w-[232px]"}
      />
      <div
        className={cn(
          "flex min-w-0 flex-1 flex-col",
          isCalendarSurface
            ? "min-h-screen min-[1200px]:h-dvh min-[1200px]:min-h-0 min-[1200px]:overflow-hidden"
            : "min-h-screen",
        )}
      >
        {/* Tablet / mobile context bar */}
        <header className="sticky top-0 z-30 flex min-h-14 items-center gap-3 border-b border-border bg-surface/95 px-4 backdrop-blur-sm min-[1200px]:hidden">
          <button
            type="button"
            className="flex min-h-11 min-w-11 items-center justify-center rounded-xl text-text hover:bg-primary-light/60"
            aria-label="開啟完整導覽"
            onClick={() => setDrawerOpen(true)}
          >
            <Menu className="h-5 w-5" />
          </button>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-text">{organization.name}</p>
            <p className="truncate text-xs text-secondary-text">
              {currentLocation?.name ?? "分店"}
              {membership?.displayName ? ` · ${membership.displayName}` : ""}
            </p>
          </div>
        </header>

        <main
          className={cn(
            "mx-auto w-full min-w-0 flex-1 px-4 pb-28 pt-5 sm:px-6 sm:pt-6 min-[1200px]:pb-10 min-[1200px]:pt-7",
            isCalendarSurface
              ? "min-[1200px]:flex min-[1200px]:min-h-0 min-[1200px]:max-w-none min-[1200px]:flex-col min-[1200px]:overflow-hidden min-[1200px]:px-5 min-[1200px]:pb-4 min-[1200px]:pt-6 xl:max-w-none xl:px-5"
              : useWideContent
                ? "max-w-3xl sm:max-w-4xl min-[1200px]:max-w-[1520px] min-[1200px]:px-8 xl:max-w-[1680px] xl:px-10"
                : "max-w-3xl sm:max-w-4xl min-[1200px]:max-w-5xl min-[1200px]:px-8",
          )}
        >
          {children}
        </main>
        <BottomNavigation />
      </div>
      <StaffNavDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} />
      <DevTenantSwitcher />
    </div>
  );
}

export function StaffShell({ children, initialUser }: StaffShellProps) {
  const router = useRouter();
  const snapshot = useSyncExternalStore(
    subscribeStaffAuth,
    getStaffAuthSnapshot,
    () => (initialUser ? `${initialUser.id}|${initialUser.email ?? ""}` : "none"),
  );
  const authenticated = snapshot !== "none";

  useEffect(() => {
    if (!authenticated) {
      router.replace("/staff/login");
    }
  }, [authenticated, router]);

  if (!authenticated) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background text-secondary-text">
        載入中…
      </div>
    );
  }

  return (
    <OrganizationProvider>
      <LeaveGuardProvider>
        <ConsultationNotificationProvider identity={snapshot}><StaffShellChrome>{children}</StaffShellChrome></ConsultationNotificationProvider>
      </LeaveGuardProvider>
    </OrganizationProvider>
  );
}
