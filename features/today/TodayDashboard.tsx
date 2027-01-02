"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import {
  CalendarDays,
  Check,
  CirclePlay,
  Clock3,
  User,
} from "lucide-react";
import { AppointmentCard } from "@/components/appointments/AppointmentCard";
import {
  NextCustomerEmpty,
  NextCustomerPanel,
} from "@/components/appointments/NextCustomerPanel";
import { StatCard } from "@/components/appointments/StatCard";
import { Avatar } from "@/components/ui/Avatar";
import {
  TodayRemoteReadErrorBoundary,
  TodayRemoteReadErrorFallback,
} from "@/features/today/today-remote-read-boundary";
import { useTodayRemoteAppointments } from "@/features/today/use-today-remote-read";
import {
  treatmentsFromRemoteListState,
  useTreatmentRemoteList,
} from "@/features/treatments/use-treatment-remote-read";
import {
  transactionsFromRemoteCommerceState,
  useCommerceRemoteTransactions,
} from "@/features/transactions/use-commerce-remote-transactions";
import { completedTransactionIdsByAppointment } from "@/lib/commerce/commerce-remote-identity";
import {
  indexTreatmentsByAppointmentId,
  presentAppointmentStatusFromTreatment,
  todayBucketFromTreatment,
} from "@/lib/treatments/treatment-today";
import { getCustomerById } from "@/data";
import { getNextAppointment, sortAppointmentsByTime } from "@/lib/appointments";
import {
  getAppointmentStatusRaw,
  subscribeAppointments,
} from "@/lib/appointment-store";
import {
  listTodayAppointments,
  transitionAppointmentStatus,
} from "@/lib/appointments/store";
import {
  isCalendarRemoteCancelEligible,
  resolveCalendarCancelSurface,
} from "@/lib/appointments/appointment-write-cancel-surface";
import { submitCalendarRemoteAppointmentCancel } from "@/features/calendar/use-calendar-remote-cancel";
import { useCalendarRemoteWrite } from "@/features/calendar/use-calendar-remote-write";
import { emitAppointmentRemoteWriteRefresh } from "@/lib/appointments/appointment-write-refresh";
import { todayBucket } from "@/lib/appointments/domain";
import { applyRosterStaffDisplayNames } from "@/lib/staff-auth/roster-display-name";
import { listMemberships } from "@/lib/tenant/organization-store";
import { getSessionRaw, parseSession, subscribeAuth } from "@/lib/auth";
import {
  calendarAppointmentHm,
  taipeiBusinessYmdFromInstant,
} from "@/lib/calendar/calendar-appointment-time";
import { useOrganization } from "@/lib/tenant/OrganizationContext";
import { PLATFORM_NAME } from "@/lib/tenant/constants";
import { canCheckout } from "@/lib/staff-auth/operational-capabilities";
import { scheduleAppointmentToTodayView } from "@/lib/today/today-appointment-view";
import { useClientNow } from "@/lib/use-client-now";
import { cn, formatTodayLabel, getGreeting } from "@/lib/utils";

type TimelineFilter = "all" | "waiting" | "active" | "done";

export function TodayDashboard({
  todayRemoteReadPilot = false,
  treatmentRemoteReadPilot = false,
  commerceRemoteReadPilot = false,
  appointmentRemoteWritePilot = false,
  appointmentRemoteMutatePilot = false,
}: {
  todayRemoteReadPilot?: boolean;
  treatmentRemoteReadPilot?: boolean;
  commerceRemoteReadPilot?: boolean;
  appointmentRemoteWritePilot?: boolean;
  appointmentRemoteMutatePilot?: boolean;
}) {
  const sessionRaw = useSyncExternalStore(subscribeAuth, getSessionRaw, () => null);
  const session = parseSession(sessionRaw);
  useSyncExternalStore(subscribeAppointments, getAppointmentStatusRaw, () => "");
  const { organization, membership, currentLocation } = useOrganization();
  const now = useClientNow();
  const day = now ?? new Date();
  const [filter, setFilter] = useState<TimelineFilter>("all");
  const checkoutAllowed = canCheckout(membership);
  // 標記未到沿用行事曆同一套把關：遠端 mutate 開啟才寫遠端，
  // 遠端讀取中不退回本機 transition，純本機才走本機。
  const remoteWrite = useCalendarRemoteWrite(appointmentRemoteWritePilot);
  const cancelSurface = resolveCalendarCancelSurface({
    calendarRemoteReadPilot: todayRemoteReadPilot,
    appointmentRemoteWritePilot,
    appointmentRemoteMutatePilot,
    authenticatedOwner: remoteWrite.canCancel,
  });
  const canMarkNoShowRole = [
    "OWNER",
    "MANAGER",
    "STAFF",
    "RECEPTIONIST",
  ].includes((membership?.role ?? "").toUpperCase());
  const locationId = currentLocation?.id ?? "";
  const remoteState = useTodayRemoteAppointments({
    organizationId: organization.id,
    locationAppId: locationId,
    nowIso: now ? now.toISOString() : null,
    enabled: todayRemoteReadPilot,
  });
  const localSchedule = todayRemoteReadPilot
    ? []
    : listTodayAppointments(
        organization.id,
        currentLocation?.id,
        day,
      );
  const remoteTreatments = useTreatmentRemoteList(
    organization.id,
    treatmentRemoteReadPilot,
  );
  const treatmentsByAppointment = indexTreatmentsByAppointmentId(
    treatmentsFromRemoteListState(remoteTreatments),
  );
  const [transactionsRefreshKey, setTransactionsRefreshKey] = useState(0);
  useEffect(() => {
    if (!commerceRemoteReadPilot) return;
    const refresh = () => setTransactionsRefreshKey((key) => key + 1);
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [commerceRemoteReadPilot]);
  const remoteTransactions = useCommerceRemoteTransactions({
    organizationId: organization.id,
    enabled: commerceRemoteReadPilot,
    refreshKey: transactionsRefreshKey,
  });
  const schedule = applyRosterStaffDisplayNames(
    todayRemoteReadPilot && remoteState.status === "data"
      ? remoteState.value
      : localSchedule,
    listMemberships(organization.id),
  );
  // Settled truth for Today's cards comes from the checkout-role endpoint
  // (STAFF included, package redemption included), not only from the
  // whole-store transaction history that STAFF cannot read. History still
  // merges in when readable; the endpoint result wins per appointment.
  const scheduleIdsKey = schedule.map((item) => item.id).join(",");
  const [settledPaid,setSettledPaid]=useState<{org:string;rows:{appointmentId:string;id:string}[]}|null>(null);
  useEffect(()=>{
    if(!commerceRemoteReadPilot||!checkoutAllowed||!scheduleIdsKey)return;
    let cancelled=false;
    const refresh=()=>{void fetch("/api/staff/commerce/settled-appointments",{method:"POST",cache:"no-store",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({organizationId:organization.id,appointmentIds:scheduleIdsKey.split(",")})}).then(async r=>{if(!r.ok)throw Error("read failed");return r.json();}).then(data=>{if(!cancelled&&Array.isArray(data.settled))setSettledPaid({org:organization.id,rows:data.settled});}).catch(()=>{if(!cancelled)setSettledPaid(null);});};
    refresh();window.addEventListener("focus",refresh);
    return()=>{cancelled=true;window.removeEventListener("focus",refresh);};
  },[organization.id,commerceRemoteReadPilot,checkoutAllowed,scheduleIdsKey,transactionsRefreshKey]);
  const paidAppointmentIds = new Map(completedTransactionIdsByAppointment(
    transactionsFromRemoteCommerceState(remoteTransactions),
  ));
  if(settledPaid?.org===organization.id)for(const row of settledPaid.rows)paidAppointmentIds.set(row.appointmentId,row.id);
  const bucketOf = (appointmentId: string, status: (typeof schedule)[number]["status"]) =>
    treatmentRemoteReadPilot
      ? todayBucketFromTreatment(
          status,
          treatmentsByAppointment.get(appointmentId)?.status,
        )
      : todayBucket(status);
  const activeSchedule = schedule.filter(
    (item) => bucketOf(item.id, item.status) !== "muted",
  );
  const mutedSchedule = schedule.filter(
    (item) => bucketOf(item.id, item.status) === "muted",
  );
  const canonicalById = new Map(
    activeSchedule.map((item) => [item.id, item.status] as const),
  );
  const scheduleById = new Map(activeSchedule.map((item) => [item.id, item]));

  const liveAppointments = activeSchedule.map((item) => {
    const view = scheduleAppointmentToTodayView(item, todayRemoteReadPilot);
    if (!treatmentRemoteReadPilot) return view;
    const presented = presentAppointmentStatusFromTreatment(
      item.status,
      treatmentsByAppointment.get(item.id)?.status,
    );
    if (presented === "COMPLETED") return { ...view, status: "completed" as const };
    if (presented === "IN_SERVICE") return { ...view, status: "in_progress" as const };
    return view;
  });
  const stats = {
    total: activeSchedule.length,
    pending: activeSchedule.filter(
      (item) => bucketOf(item.id, item.status) === "waiting",
    ).length,
    inProgress: activeSchedule.filter(
      (item) => bucketOf(item.id, item.status) === "active",
    ).length,
    completed: activeSchedule.filter(
      (item) => bucketOf(item.id, item.status) === "done",
    ).length,
  };
  const appointments = sortAppointmentsByTime(liveAppointments);

  const filtered =
    filter === "all"
      ? appointments
      : appointments.filter((apt) => {
          const canonical = canonicalById.get(apt.id);
          if (!canonical) {
            if (filter === "waiting") return apt.status === "pending";
            if (filter === "active") return apt.status === "in_progress";
            return apt.status === "completed";
          }
          return bucketOf(apt.id, canonical) === filter;
        });

  const nextAppointment = getNextAppointment(appointments);
  const nextCanonical = nextAppointment
    ? canonicalById.get(nextAppointment.id)
    : undefined;
  const nextCustomer = nextAppointment
    ? safeLocalCustomer(nextAppointment.customerId, organization.id)
    : undefined;
  const taipeiTodayYmd = now ? taipeiBusinessYmdFromInstant(now) : null;
  const todayLabel = todayRemoteReadPilot
    ? taipeiTodayYmd
      ? formatTaipeiBusinessDayLabel(taipeiTodayYmd)
      : null
    : now
      ? formatTodayLabel(now)
      : null;

  const remoteLoading = todayRemoteReadPilot && remoteState.status === "loading";
  const name = membership?.displayName ?? session?.name ?? "美容師";
  const initials = session?.avatarInitials ?? name.slice(0, 1);
  const greeting = now ? getGreeting(now) : null;

  const filterPills: { id: TimelineFilter; label: string; count: number }[] = [
    { id: "all", label: "全部", count: stats.total },
    { id: "waiting", label: "待服務", count: stats.pending },
    { id: "active", label: "服務中", count: stats.inProgress },
    { id: "done", label: "已完成", count: stats.completed },
  ];

  return (
    <div className="min-w-0">
      <header className="mb-5 flex items-start justify-between gap-4">
        <div className="min-w-0 space-y-1.5">
          <p className="text-[11px] tracking-[0.18em] text-secondary-text">
            {PLATFORM_NAME}
            <span className="mx-1.5 text-border">·</span>
            <span className="tracking-normal text-secondary-text">
              {organization.name}
            </span>
          </p>
          <h1 className="text-xl font-semibold tracking-tight text-text sm:text-2xl">
            {name}
            {greeting ? (
              <span className="text-primary">，{greeting}</span>
            ) : null}
          </h1>
          <p className="text-sm text-secondary-text">
            今日共有 {stats.total} 位客人
            {todayLabel ? (
              <>
                <span className="mx-1.5 text-border">·</span>
                {todayLabel}
              </>
            ) : null}
          </p>
        </div>
        <Avatar initials={initials} name={name} className="shrink-0" />
      </header>

      <section className="mb-5 grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
        <StatCard
          label="今日預約"
          value={stats.total}
          accent="default"
          icon={<CalendarDays className="h-4 w-4" strokeWidth={1.75} />}
        />
        <StatCard
          label="待服務"
          value={stats.pending}
          accent="warning"
          icon={<Clock3 className="h-4 w-4" strokeWidth={1.75} />}
        />
        <StatCard
          label="服務中"
          value={stats.inProgress}
          accent="primary"
          icon={<CirclePlay className="h-4 w-4" strokeWidth={1.75} />}
        />
        <StatCard
          label="已完成"
          value={stats.completed}
          accent="success"
          icon={<Check className="h-4 w-4" strokeWidth={2} />}
        />
      </section>

      {remoteLoading ? (
        <p className="mb-4 text-[13px] text-secondary-text" role="status">
          讀取今日預約中…
        </p>
      ) : null}
      {todayRemoteReadPilot && remoteState.status === "error" ? (
        <div className="mb-4">
          <TodayRemoteReadErrorFallback message={remoteState.message} />
        </div>
      ) : null}

      {remoteLoading ? null : nextAppointment ? (
        <section className="mb-5 min-[1200px]:hidden">
          <NextCustomerPanel
            appointment={nextAppointment}
            customer={nextCustomer}
            canonicalStatus={nextCanonical}
            compact
            readOnly={todayRemoteReadPilot}
            treatmentRemoteRead={treatmentRemoteReadPilot}
            remoteTreatment={
              nextAppointment
                ? treatmentsByAppointment.get(nextAppointment.id) ?? null
                : null
            }
            commerceRemoteRead={commerceRemoteReadPilot}
            allowCheckout={checkoutAllowed}
            paidAppointmentIds={paidAppointmentIds}
          />
        </section>
      ) : (
        <section className="mb-5 min-[1200px]:hidden">
          <NextCustomerEmpty />
        </section>
      )}

      <div className="min-[1200px]:grid min-[1200px]:grid-cols-[minmax(0,72fr)_minmax(17rem,28fr)] min-[1200px]:items-start min-[1200px]:gap-6 xl:gap-7">
        <section className="min-w-0">
          <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
            <h2 className="text-base font-semibold text-text sm:text-lg">
              今日行程
            </h2>
          </div>

          <div
            className="mb-4 flex flex-wrap gap-1.5"
            role="tablist"
            aria-label="行程篩選"
          >
            {filterPills.map((pill) => {
              const active = filter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setFilter(pill.id)}
                  className={cn(
                    "inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors",
                    active
                      ? "border-primary/35 bg-primary-light text-primary"
                      : "border-border bg-surface text-secondary-text hover:bg-primary-light/40",
                  )}
                >
                  {pill.label}
                  <span
                    className={cn(
                      "tabular-nums",
                      active ? "text-primary" : "text-secondary-text/80",
                    )}
                  >
                    {pill.count}
                  </span>
                </button>
              );
            })}
          </div>

          <TodayRemoteReadErrorBoundary>
          <div className="relative space-y-3">
            <div
              className="absolute bottom-4 left-[0.7rem] top-4 hidden w-px bg-border sm:block"
              aria-hidden
            />
            {filtered.length === 0 && !remoteLoading ? (
              <p className="rounded-2xl border border-dashed border-border px-4 py-8 text-center text-sm text-secondary-text">
                {appointments.length === 0
                  ? "今天還沒有預約"
                  : "此篩選沒有符合的行程"}
              </p>
            ) : null}
            {filtered.map((appointment) => {
              const isInProgress = appointment.status === "in_progress";
              const isCompleted = appointment.status === "completed";
              const canonicalStatus = canonicalById.get(appointment.id);

              return (
                <div key={appointment.id} className="relative sm:pl-8">
                  <span
                    className={cn(
                      "absolute left-[0.35rem] top-5 hidden h-3 w-3 items-center justify-center rounded-full border-2 bg-surface sm:flex",
                      isInProgress && "border-primary bg-primary",
                      isCompleted &&
                        "border-[#4F7A5C]/70 bg-[#E8F3EC] text-[#4F7A5C]",
                      !isInProgress &&
                        !isCompleted &&
                        "border-primary bg-surface",
                    )}
                    aria-hidden
                  >
                    {isCompleted ? (
                      <Check className="h-2 w-2" strokeWidth={3} />
                    ) : null}
                  </span>
                  <AppointmentCard
                    appointment={appointment}
                    canonicalStatus={canonicalStatus}
                    readOnly={todayRemoteReadPilot}
                    treatmentRemoteRead={treatmentRemoteReadPilot}
                    remoteTreatment={
                      treatmentsByAppointment.get(appointment.id) ?? null
                    }
                    commerceRemoteRead={commerceRemoteReadPilot}
                    allowCheckout={checkoutAllowed}
                    paidAppointmentIds={paidAppointmentIds}
                    canCancelStart={["OWNER", "MANAGER"].includes(
                      (membership?.role ?? "").toUpperCase(),
                    )}
                    canMarkNoShow={(() => {
                      const item = scheduleById.get(appointment.id);
                      if (!item || !canMarkNoShowRole) return false;
                      if (
                        !["BOOKED", "CONFIRMED", "ARRIVED"].includes(item.status)
                      ) {
                        return false;
                      }
                      return (
                        cancelSurface.localCancel ||
                        isCalendarRemoteCancelEligible({
                          remoteCancelAvailable:
                            cancelSurface.remoteCancelAvailable,
                          appointmentId: item.id,
                          status: item.status,
                          updatedAt: item.updatedAt,
                        })
                      );
                    })()}
                    onMarkNoShow={async () => {
                      const item = scheduleById.get(appointment.id);
                      if (!item) throw new Error("找不到這筆預約，無法標記未到");
                      if (
                        isCalendarRemoteCancelEligible({
                          remoteCancelAvailable:
                            cancelSurface.remoteCancelAvailable,
                          appointmentId: item.id,
                          status: item.status,
                          updatedAt: item.updatedAt,
                        })
                      ) {
                        await submitCalendarRemoteAppointmentCancel({
                          organizationId: organization.id,
                          appointmentId: item.id,
                          expectedUpdatedAt: item.updatedAt,
                          customerId: item.customerId || undefined,
                          locationId: item.locationId,
                          startAt: item.startAt,
                          status: "NO_SHOW",
                          statusReason: "客人未到",
                        });
                      } else if (cancelSurface.localCancel) {
                        transitionAppointmentStatus(
                          organization.id,
                          item.id,
                          "NO_SHOW",
                          membership?.userId,
                        );
                      } else {
                        throw new Error("目前無法標記未到");
                      }
                      // Same invalidation signal cancel-start emits: Today
                      // remote list refetches, card moves to 取消／未到
                      // grey area and 待服務 count drops without a reload.
                      emitAppointmentRemoteWriteRefresh({
                        organizationId: organization.id,
                        customerId: item.customerId || undefined,
                        locationId: item.locationId,
                        startAt: item.startAt,
                      });
                    }}
                  />
                </div>
              );
            })}
          </div>

          {mutedSchedule.length > 0 ? (
            <div className="mt-7">
              <div className="mb-3.5 flex items-center gap-2.5">
                <h3 className="text-[15px] font-bold tracking-wide text-[#6d574b] sm:text-base">
                  取消 / 未到
                </h3>
                <span className="rounded-full border border-[#ead9cb] bg-[#f3e9e0] px-2.5 py-0.5 text-xs font-bold leading-5 text-[#9a7d6c]">
                  {mutedSchedule.length} 筆
                </span>
              </div>
              <div className="relative space-y-3.5 pl-7 sm:pl-8">
                <div
                  className="absolute bottom-4 left-[0.5rem] top-4 w-0.5 rounded-full bg-[#e9dccd] sm:left-[0.65rem]"
                  aria-hidden
                />
                {[...mutedSchedule]
                  .sort((a, b) => a.startAt.localeCompare(b.startAt))
                  .map((item) => {
                    const isNoShow = item.status === "NO_SHOW";
                    return (
                      <div key={item.id} className="relative">
                        <span
                          className={cn(
                            "absolute -left-7 top-5 flex h-[18px] w-[18px] items-center justify-center rounded-full border-2 bg-[#fffdfb] sm:-left-[1.875rem]",
                            isNoShow
                              ? "border-[#d98a83]"
                              : "border-[#c9bcb0]",
                          )}
                          aria-hidden
                        >
                          <span
                            className={cn(
                              "h-[9px] w-[9px] rounded-full",
                              isNoShow ? "bg-[#c94f46]" : "bg-[#a99a8d]",
                            )}
                          />
                        </span>
                        <article className="rounded-2xl border border-[#e6ddd4] bg-[#f2ede8] px-4 py-3.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded-full border border-[#e0d2c2] bg-[#fffdfb] px-3 py-0.5 text-sm font-bold leading-6 tabular-nums text-[#7a5c4d]">
                              {calendarAppointmentHm(
                                item.startAt,
                                todayRemoteReadPilot,
                              )}
                            </span>
                            <span className="min-w-0 break-words text-[15px] font-bold tracking-wide text-[#57453b] sm:text-base">
                              {item.customerName}
                            </span>
                            <span
                              className={cn(
                                "shrink-0 rounded-full px-2.5 py-1 text-xs font-bold leading-none tracking-wide",
                                isNoShow
                                  ? "bg-[#f9e2de] text-[#b2443c]"
                                  : "bg-[#e8e1da] text-[#7d726a]",
                              )}
                            >
                              {isNoShow ? "未到" : "已取消"}
                            </span>
                          </div>
                          <p className="mt-1.5 break-words text-sm leading-relaxed text-[#7d6a5e]">
                            {item.serviceName}
                          </p>
                          {item.durationMinutes > 0 || item.staffName ? (
                            <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-[#9a8578]">
                              {item.durationMinutes > 0 ? (
                                <span className="inline-flex items-center gap-1.5">
                                  <Clock3
                                    className="h-3.5 w-3.5 shrink-0"
                                    strokeWidth={2}
                                    aria-hidden
                                  />
                                  {item.durationMinutes} 分鐘
                                </span>
                              ) : null}
                              {item.staffName ? (
                                <span className="inline-flex min-w-0 items-center gap-1.5">
                                  <User
                                    className="h-3.5 w-3.5 shrink-0"
                                    strokeWidth={2}
                                    aria-hidden
                                  />
                                  <span className="break-words">
                                    美容師 {item.staffName}
                                  </span>
                                </span>
                              ) : null}
                            </div>
                          ) : null}
                        </article>
                      </div>
                    );
                  })}
              </div>
            </div>
          ) : null}
          </TodayRemoteReadErrorBoundary>
        </section>

        <aside className="hidden min-w-0 min-[1200px]:block">
          {remoteLoading ? null : nextAppointment ? (
            <NextCustomerPanel
              appointment={nextAppointment}
              customer={nextCustomer}
              sticky
              canonicalStatus={nextCanonical}
              readOnly={todayRemoteReadPilot}
              treatmentRemoteRead={treatmentRemoteReadPilot}
              remoteTreatment={
                nextAppointment
                  ? treatmentsByAppointment.get(nextAppointment.id) ?? null
                  : null
              }
              commerceRemoteRead={commerceRemoteReadPilot}
              allowCheckout={checkoutAllowed}
              paidAppointmentIds={paidAppointmentIds}
            />
          ) : (
            <NextCustomerEmpty sticky />
          )}
        </aside>
      </div>
    </div>
  );
}

function safeLocalCustomer(customerId: string, organizationId: string) {
  try {
    return getCustomerById(customerId, organizationId);
  } catch {
    return undefined;
  }
}

function formatTaipeiBusinessDayLabel(ymd: string): string {
  const [year, month, day] = ymd.split("-").map(Number);
  return formatTodayLabel(new Date(year, (month ?? 1) - 1, day ?? 1, 12, 0, 0));
}
