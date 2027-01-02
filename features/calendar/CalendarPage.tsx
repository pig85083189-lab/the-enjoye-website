"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { AlertTriangle, CalendarDays, Check, ChevronLeft, ChevronRight, Filter, Palmtree, Plus, Users, X } from "lucide-react";
import { AdditionalCoursePicker } from "@/features/calendar/AdditionalCoursePicker";
import { OnsiteServiceAdjustment } from "@/features/calendar/OnsiteServiceAdjustment";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import {
  AppointmentQuickView,
  CancelAppointmentDialog,
} from "@/features/calendar/AppointmentQuickView";
import {
  CalendarRemoteReadErrorBoundary,
  CalendarRemoteReadErrorFallback,
} from "@/features/calendar/calendar-remote-read-boundary";
import {
  MobileStaffDayView,
  StaffDayGrid,
  WeekGrid,
} from "@/features/calendar/CalendarViews";
import { useCalendarRemoteAppointments } from "@/features/calendar/use-calendar-remote-read";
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
} from "@/lib/treatments/treatment-today";
import { submitCalendarRemoteAppointmentCancel } from "@/features/calendar/use-calendar-remote-cancel";
import {
  submitCalendarRemoteAppointmentCreate,
  useCalendarRemoteWrite,
} from "@/features/calendar/use-calendar-remote-write";
import {
  addDays,
  CALENDAR_ROSE_FILL,
  CALENDAR_ROSE_HOVER,
  startOfWeek,
  WEEKDAY,
} from "@/features/calendar/grid-shared";
import {
  getAppointmentStatusRaw,
  subscribeAppointments,
} from "@/lib/appointment-store";
import { DEFAULT_SERVICE_DURATION_MINUTES } from "@/lib/appointments/calendar-config";
import { allocateAppointmentWriteAppId } from "@/lib/appointments/appointment-write-command";
import { filterAppointmentWriteCustomers } from "@/lib/appointments/appointment-write-customer-search";
import {
  appointmentWriteStaffToMembership,
  filterAppointmentWriteStaff,
} from "@/lib/appointments/appointment-write-form-catalog";
import {
  isCalendarRemoteCancelEligible,
  resolveCalendarCancelSurface,
} from "@/lib/appointments/appointment-write-cancel-surface";
import { resolveCalendarCreateSurface } from "@/lib/appointments/appointment-write-surface";
import {
  AppointmentCreateSubmission,
  appointmentWriteSaveDisabled,
} from "@/lib/appointments/appointment-write-submit";
import { appointmentWriteRangeFromTaipei } from "@/lib/appointments/appointment-write-time";
import { appointmentWriteUserMessage } from "@/lib/appointments/appointment-write-ui-error";
import {
  isStaffMultiServiceBookingErrorCode,
  StaffMultiServiceBookingError,
} from "@/lib/appointments/staff-multi-service-booking-errors";
import {
  addMinutes,
  combineLocalDateTime,
  formatHm,
  formatYmd,
  STATUS_LABEL,
  type ScheduleAppointment,
} from "@/lib/appointments/domain";
import {
  createAppointment,
  listAppointments,
  staffOptionsForLocation,
  transitionAppointmentStatus,
  updateAppointment,
} from "@/lib/appointments/store";
import { canCheckout } from "@/lib/staff-auth/operational-capabilities";
import { applyRosterStaffDisplayNames } from "@/lib/staff-auth/roster-display-name";
import {
  resolveSelectedAppointment,
  shouldRenderQuickView,
  shouldResetCalendarSelection,
} from "@/lib/calendar/selection";
import {
  buildStaffWorkloadRows,
  computeTotalWorkload,
  formatWorkloadHours,
} from "@/lib/calendar/workload";
import {
  describeAvailability,
  findAvailableStaff,
  getStaffAvailability,
} from "@/lib/staff-schedule/availability";
import {
  getStaffScheduleRevision,
  listBookableStaff,
  subscribeStaffSchedule,
} from "@/lib/staff-schedule/store";
import { overtimeStickerImage, type OvertimeStickerId } from "@/lib/staff-schedule/overtime";
import { evaluateBookingRules, type BookingDayContext } from "@/lib/staff-schedule/booking-rules";
import {
  writeCalendarViewPrefs,
  type CalendarViewMode,
} from "@/lib/staff-schedule/prefs";
import { localCustomerRepository } from "@/lib/repositories/local-customer-repository";
import { getServicesForOrganization } from "@/data/mock-services";
import { selectableServicesForBooking } from "@/lib/services/service-catalog-derived";
import { calendarViewRangeUtc } from "@/lib/calendar/calendar-appointment-time";
import { utcIsoToTaipeiLocal } from "@/lib/persistence/appointment-time";
import {
  calendarAppointmentHm,
  calendarAppointmentYmd,
} from "@/lib/calendar/calendar-appointment-time";
import { useOrganization } from "@/lib/tenant/OrganizationContext";
import { useClientNow } from "@/lib/use-client-now";
import { cn } from "@/lib/utils";
import type { StaffMembership } from "@/types/saas";

function useDialogA11y(onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  useEffect(() => {
    const root = ref.current;
    const previous =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const focusable = () =>
      Array.from(
        root?.querySelectorAll<HTMLElement>(
          "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])",
        ) ?? [],
      ).filter((el) => !el.hasAttribute("disabled"));
    focusable()[0]?.focus();
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusable();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus();
    };
  }, []);
  return ref;
}

export interface CreatePrefill {
  staffId?: string;
  customerId?: string;
  serviceId?: string;
  dateYmd?: string;
  startHm?: string;
}

function formatDayTitle(day: Date): string {
  const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
  return `${day.getFullYear()}年${day.getMonth() + 1}月${day.getDate()}日(週${weekdays[day.getDay()]})`;
}

function formatWeekTitle(weekStart: Date): string {
  const end = addDays(weekStart, 6);
  const sameMonth = weekStart.getMonth() === end.getMonth();
  if (sameMonth) {
    return `${weekStart.getMonth() + 1}月${weekStart.getDate()}日 – ${end.getDate()}日`;
  }
  return `${weekStart.getMonth() + 1}月${weekStart.getDate()}日 – ${end.getMonth() + 1}月${end.getDate()}日`;
}

export function CalendarPage({
  calendarRemoteReadPilot = false,
  appointmentRemoteWritePilot = false,
  appointmentRemoteMutatePilot = false,
  oneTimeWalkinBooking = false,
  treatmentRemoteReadPilot = false,
  commerceRemoteReadPilot = false,
}: {
  calendarRemoteReadPilot?: boolean;
  appointmentRemoteWritePilot?: boolean;
  appointmentRemoteMutatePilot?: boolean;
  oneTimeWalkinBooking?: boolean;
  treatmentRemoteReadPilot?: boolean;
  commerceRemoteReadPilot?: boolean;
}) {
  const { organization, currentLocation, locations, membership } =
    useOrganization();
  const revision = useSyncExternalStore(
    subscribeAppointments,
    getAppointmentStatusRaw,
    () => "",
  );
  const scheduleRev = useSyncExternalStore(
    subscribeStaffSchedule,
    getStaffScheduleRevision,
    () => "",
  );
  void revision;
  void scheduleRev;
  const now = useClientNow();

  const [anchor, setAnchor] = useState(() => new Date());
  const [view, setView] = useState<"month" | CalendarViewMode>("month");
  const [calendarScope, setCalendarScope] = useState<"all" | "mine">("all");
  const [mobileDay, setMobileDay] = useState(() => new Date());
  const [mobileMonthMode, setMobileMonthMode] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(false);
  const [prefill, setPrefill] = useState<CreatePrefill | null>(null);
  const [staffFilter, setStaffFilter] = useState<string[]>([]);
  const [partnerFilterOpen, setPartnerFilterOpen] = useState(false);
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);
  const [dayCardOpen, setDayCardOpen] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<ScheduleAppointment | null>(
    null,
  );
  const [cancelMode, setCancelMode] = useState<"cancel" | "no-show">("cancel");
  const [blockedMsg, setBlockedMsg] = useState<string | null>(null);
  const remoteWrite = useCalendarRemoteWrite(appointmentRemoteWritePilot);
  const createSurface = resolveCalendarCreateSurface({
    calendarRemoteReadPilot,
    appointmentRemoteWritePilot,
    canCreateAppointment: remoteWrite.canCreate,
  });
  const cancelSurface = resolveCalendarCancelSurface({
    calendarRemoteReadPilot,
    appointmentRemoteWritePilot,
    appointmentRemoteMutatePilot,
    authenticatedOwner: remoteWrite.canCancel,
  });

  const locationId = currentLocation?.id ?? locations[0]?.id ?? "";
  const staffRoster =
    remoteWrite.status === "ready"
      ? filterAppointmentWriteStaff(remoteWrite.catalog.staff, locationId).map((staff) =>
          appointmentWriteStaffToMembership(staff, organization.id),
        )
      : listBookableStaff(organization.id, locationId);
  const visibleStaff =
    staffFilter.length === 0
      ? staffRoster
      : staffRoster.filter((s) => staffFilter.includes(s.userId));

  const weekStart = startOfWeek(anchor);
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const rangeFrom = view === "week" ? weekStart : startOfDayLocal(anchor);
  const rangeTo =
    view === "week" ? addDays(weekStart, 6) : startOfDayLocal(anchor);
  const remoteRange = calendarViewRangeUtc({
    view: view === "week" ? "week" : "day",
    dayYmd: formatYmd(anchor),
    weekStartYmd: formatYmd(weekStart),
  });
  const remoteState = useCalendarRemoteAppointments({
    organizationId: organization.id,
    locationAppId: locationId,
    startsAt: remoteRange.startsAt,
    endsAt: remoteRange.endsAt,
    enabled: calendarRemoteReadPilot,
  });
  // Separate monthly read keeps the desktop day/week queries unchanged.
  const monthStart = new Date(mobileDay.getFullYear(), mobileDay.getMonth(), 1);
  const nextMonthStart = new Date(mobileDay.getFullYear(), mobileDay.getMonth() + 1, 1);
  const monthRemoteState = useCalendarRemoteAppointments({
    organizationId: organization.id,
    locationAppId: locationId,
    startsAt: new Date(`${formatYmd(monthStart)}T00:00:00+08:00`).toISOString(),
    endsAt: new Date(`${formatYmd(nextMonthStart)}T00:00:00+08:00`).toISOString(),
    enabled: calendarRemoteReadPilot,
  });
  const remoteTransactions = useCommerceRemoteTransactions({
    organizationId: organization.id,
    enabled: commerceRemoteReadPilot,
  });
  const localAppointments = calendarRemoteReadPilot
    ? []
    : listAppointments({
        organizationId: organization.id,
        locationId,
      });
  const remoteTreatments = useTreatmentRemoteList(
    organization.id,
    treatmentRemoteReadPilot,
  );
  const treatmentsByAppointment = indexTreatmentsByAppointmentId(
    treatmentsFromRemoteListState(remoteTreatments),
  );
  const appointments = applyRosterStaffDisplayNames(
    calendarRemoteReadPilot && remoteState.status === "data"
      ? remoteState.value
      : localAppointments,
    staffRoster,
  ).map((item) => {
    if (!treatmentRemoteReadPilot) return item;
    const presented = presentAppointmentStatusFromTreatment(
      item.status,
      treatmentsByAppointment.get(item.id)?.status,
    );
    return presented === item.status ? item : { ...item, status: presented };
  });
  const scheduleDay = view === "day" ? anchor : (now ?? anchor);
  const rangeFromYmd = formatYmd(rangeFrom);
  const rangeToYmd = formatYmd(rangeTo);
  const scheduleDayYmd = formatYmd(scheduleDay);

  const workloadRows = useMemo(
    () =>
      buildStaffWorkloadRows({
        staff: staffRoster,
        appointments,
        from: rangeFrom,
        toInclusive: rangeTo,
        organizationId: organization.id,
        locationId,
        scheduleDay,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by ymd strings
    [
      staffRoster,
      appointments,
      rangeFromYmd,
      rangeToYmd,
      organization.id,
      locationId,
      scheduleDayYmd,
      view,
    ],
  );
  const totalLoad = useMemo(
    () => computeTotalWorkload(appointments, rangeFrom, rangeTo),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [appointments, rangeFromYmd, rangeToYmd],
  );

  function setViewPersisted(next: "month" | CalendarViewMode) {
    setView(next);
    if (next !== "month") {
      writeCalendarViewPrefs(organization.id, { desktopView: next });
    }
    setSelectedId(null);
  }

  function goToDay(next: Date) {
    setAnchor(next);
    setMobileDay(next);
    setSelectedId(null);
  }

  function openCreate(nextPrefill?: CreatePrefill) {
    if (!createSurface.createEnabled) return;
    setSelectedId(null);
    setEditing(false);
    setPrefill(nextPrefill ?? null);
    setCreating(true);
  }

  function selectAppointment(item: ScheduleAppointment) {
    setSelectedId(item.id);
  }

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!createSurface.createEnabled) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("create") !== "1") return;
    const nextPrefill: CreatePrefill = {
      customerId: params.get("customer") || undefined,
      serviceId: params.get("service") || undefined,
      staffId: params.get("staff") || undefined,
    };
    const url = new URL(window.location.href);
    url.searchParams.delete("create");
    url.searchParams.delete("customer");
    url.searchParams.delete("service");
    url.searchParams.delete("staff");
    url.searchParams.delete("followUp");
    window.history.replaceState({}, "", url.pathname + url.search);
    queueMicrotask(() => {
      setSelectedId(null);
      setEditing(false);
      setPrefill(nextPrefill);
      setCreating(true);
    });
  }, [organization.id, createSurface.createEnabled]);

  function toggleStaffFilter(staffId: string) {
    const next = staffFilter.includes(staffId)
      ? staffFilter.filter((id) => id !== staffId)
      : [...staffFilter, staffId];
    setStaffFilter(next);
    if (!selectedId) return;
    const item = appointments.find((row) => row.id === selectedId);
    if (item && next.length > 0 && !next.includes(item.staffId)) {
      setSelectedId(null);
    }
  }

  const filteredAppointments =
    staffFilter.length === 0
      ? appointments
      : appointments.filter((a) => staffFilter.includes(a.staffId));

  const resolved = resolveSelectedAppointment(filteredAppointments, selectedId);
  const selected =
    resolved &&
    !shouldResetCalendarSelection({
      selectedId,
      appointments: filteredAppointments,
      view: view === "week" ? "week" : "day",
      anchor,
      weekStart,
      useTaipeiTime: calendarRemoteReadPilot,
    })
      ? resolved
      : null;
  const knownStaffIds = new Set(staffRoster.map((s) => s.userId));
  const unmappedStaffCount = appointments.filter(
    (item) => item.staffId && !knownStaffIds.has(item.staffId),
  ).length;

  // Day view follows the partner funnel filter (staffFilter) directly:
  // empty = all partners, otherwise exactly the funnel selection.
  // Only a single selected partner is prefilled when creating.
  const mobileCreateStaffId =
    staffFilter.length === 1 ? staffFilter[0] : undefined;

  useEffect(() => {
    if (!blockedMsg) return;
    const id = window.setTimeout(() => setBlockedMsg(null), 3200);
    return () => window.clearTimeout(id);
  }, [blockedMsg]);

  const showQuickView = shouldRenderQuickView({
    selected,
    editing,
    creating,
  });
  const allowRemoteCancel = Boolean(
    selected &&
      isCalendarRemoteCancelEligible({
        remoteCancelAvailable: cancelSurface.remoteCancelAvailable,
        appointmentId: selected.id,
        status: selected.status,
        updatedAt: selected.updatedAt,
      }),
  );
  const cancelItem = cancelTarget
    ? (appointments.find((item) => item.id === cancelTarget.id) ?? cancelTarget)
    : null;

  const myStaffId = membership?.userId ?? "";
  const canManageLeave = ["OWNER", "MANAGER", "ADMIN"].includes(membership?.role ?? "");
  // 不加班標記：上班日 10:00–20:30 預設開放，只顯示員工標記不加班的日子。
  // SQL 未執行時 API 回 ready:false，這裡不顯示標記、不假裝已標記。
  const [monthOvertime, setMonthOvertime] = useState<Array<{ id: string; date: string; cutoffTime: string | null; staffId: string; staffDisplayName: string; sticker?: OvertimeStickerId }>>([]);
  const overtimeMonthKey = `${mobileDay.getFullYear()}-${String(mobileDay.getMonth() + 1).padStart(2, "0")}`;
  useEffect(() => {
    if (!locationId) return;
    const controller = new AbortController();
    const [y, mo] = overtimeMonthKey.split("-").map(Number);
    const last = String(new Date(y, mo, 0).getDate()).padStart(2, "0");
    const params = new URLSearchParams({ locationId, from: `${overtimeMonthKey}-01`, to: `${overtimeMonthKey}-${last}` });
    void fetch(`/api/staff/no-overtime?${params}`, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        const result = await response.json().catch(() => null);
        if (!controller.signal.aborted) setMonthOvertime(response.ok ? (result?.noOvertime ?? []) : []);
      })
      .catch(() => { if (!controller.signal.aborted) setMonthOvertime([]); });
    return () => controller.abort();
  }, [locationId, overtimeMonthKey]);
  const overtimeByDate = useMemo(() => {
    const map = new Map<string, typeof monthOvertime>();
    for (const row of monthOvertime) {
      if (staffFilter.length > 0 && !staffFilter.includes(row.staffId)) continue;
      map.set(row.date, [...(map.get(row.date) ?? []), row]);
    }
    return map;
  }, [monthOvertime, staffFilter]);
  const monthSource =
    calendarRemoteReadPilot && monthRemoteState.status === "data"
      ? monthRemoteState.value
      : localAppointments;
  const monthAppointments = applyRosterStaffDisplayNames(monthSource, staffRoster)
    .filter((item) => item.status !== "CANCELLED" && item.status !== "NO_SHOW")
    .filter((item) => staffFilter.length === 0 || staffFilter.includes(item.staffId))
    // 客人預約與所有人行事曆都看全店，夥伴篩選器決定顯示誰
    .sort((a, b) => a.startAt.localeCompare(b.startAt));
  const conflictIds = new Set<string>();
  for (let i = 0; i < monthAppointments.length; i += 1) {
    for (let j = i + 1; j < monthAppointments.length; j += 1) {
      const a = monthAppointments[i];
      const b = monthAppointments[j];
      if (a.staffId && a.staffId === b.staffId && a.startAt < b.endAt && b.startAt < a.endAt) {
        conflictIds.add(a.id);
        conflictIds.add(b.id);
      }
    }
  }
  const selectedDayRows = monthAppointments.filter(
    (item) => calendarAppointmentYmd(item.startAt, calendarRemoteReadPilot) === formatYmd(mobileDay),
  );
  // Settled truth for the appointment detail comes from the checkout-role
  // endpoint (STAFF included, package redemption included), matching Today
  // (PR #244) — not only from the whole-store transaction history that
  // STAFF cannot read. History still merges in when readable; the endpoint
  // result wins per appointment. Day/week and month rows are both covered
  // so a detail opened from either view is judged the same way.
  const checkoutAllowed = canCheckout(membership);
  const settledIdsKey = [
    ...new Set([...appointments, ...monthAppointments].map((item) => item.id)),
  ]
    .sort()
    .join(",");
  const [settledPaid, setSettledPaid] = useState<{
    org: string;
    rows: { appointmentId: string; id: string }[];
  } | null>(null);
  useEffect(() => {
    if (!commerceRemoteReadPilot || !checkoutAllowed || !settledIdsKey) return;
    let cancelled = false;
    const refresh = () => {
      const ids = settledIdsKey.split(",");
      const chunks: string[][] = [];
      for (let i = 0; i < ids.length; i += 500) chunks.push(ids.slice(i, i + 500));
      void Promise.all(
        chunks.map((appointmentIds) =>
          fetch("/api/staff/commerce/settled-appointments", {
            method: "POST",
            cache: "no-store",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ organizationId: organization.id, appointmentIds }),
          }).then(async (r) => {
            if (!r.ok) throw Error("read failed");
            return r.json();
          }),
        ),
      )
        .then((results) => {
          if (cancelled) return;
          const rows = results.flatMap((data) =>
            Array.isArray(data.settled) ? data.settled : [],
          );
          setSettledPaid({ org: organization.id, rows });
        })
        .catch(() => {
          if (!cancelled) setSettledPaid(null);
        });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", refresh);
    };
  }, [organization.id, commerceRemoteReadPilot, checkoutAllowed, settledIdsKey]);
  const paidAppointmentIds = new Map(
    completedTransactionIdsByAppointment(
      transactionsFromRemoteCommerceState(remoteTransactions),
    ),
  );
  if (settledPaid?.org === organization.id)
    for (const row of settledPaid.rows)
      paidAppointmentIds.set(row.appointmentId, row.id);
  const monthCells = Array.from(
    {
      length:
        Math.ceil(
          (monthStart.getDay() +
            new Date(mobileDay.getFullYear(), mobileDay.getMonth() + 1, 0).getDate()) /
            7,
        ) * 7,
    },
    (_, index) =>
      new Date(mobileDay.getFullYear(), mobileDay.getMonth(), index - monthStart.getDay() + 1),
  );
  const scopeTabs = (
    <div className="relative shrink-0">
      <button type="button" aria-label={calendarScope === "all" ? "客人預約，點此切換所有人行事曆" : "所有人行事曆，點此切換客人預約"} aria-expanded={scopeMenuOpen} title={calendarScope === "all" ? "客人預約" : "所有人行事曆"} onClick={() => setScopeMenuOpen((open) => !open)} className="relative flex min-h-11 min-w-11 items-center justify-center rounded-full border border-[#e8dcc8] bg-white text-[#8a6a4a]">
        <Users className="h-5 w-5" />
        <span className="absolute bottom-0 right-0 flex h-5 min-w-5 items-center justify-center rounded-full bg-[#b08968] px-1 text-[10px] font-black text-white">{calendarScope === "all" ? "客" : "全"}</span>
      </button>
      {scopeMenuOpen ? (
        <>
          <button type="button" aria-label="關閉範圍選單" className="fixed inset-0 z-40 cursor-default bg-black/20" onClick={() => setScopeMenuOpen(false)} />
          <div className="absolute left-0 top-[calc(100%+8px)] z-50 w-48 rounded-3xl border border-[#e8dcc8] bg-[#fffaf2] p-2 shadow-xl" role="menu" aria-label="行事曆範圍">
            {([["all", "客人預約"], ["mine", "所有人行事曆"]] as const).map(([id, label]) => (
              <button key={id} type="button" role="menuitemradio" aria-checked={calendarScope === id} onClick={() => { setCalendarScope(id); setSelectedId(null); setScopeMenuOpen(false); }} className={cn("flex min-h-11 w-full items-center justify-between rounded-2xl px-3 text-left text-sm font-bold", calendarScope === id ? "bg-[#f3e5d3] text-[#8a6a4a]" : "text-[#5b4636]")}>
                {label}{calendarScope === id ? <Check className="h-4 w-4" /> : null}
              </button>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
  const partnerFilterActive = staffFilter.length > 0;
  const partnerFilter = (
    <div className="relative shrink-0">
      <button
        type="button"
        aria-label={partnerFilterActive ? `夥伴篩選，已選 ${staffFilter.length} 人` : "夥伴篩選"}
        aria-expanded={partnerFilterOpen}
        onClick={() => setPartnerFilterOpen((open) => !open)}
        className={cn(
          "relative flex h-11 min-h-11 w-11 min-w-11 shrink-0 items-center justify-center rounded-full border text-[#8a6a4a] transition-colors",
          partnerFilterActive ? "border-[#b08968] bg-[#b08968] text-white" : "border-[#e8dcc8] bg-white",
        )}
      >
        <Filter className="h-5 w-5" />
        {partnerFilterActive ? (
          <span className="absolute right-0 top-0 flex h-5 min-w-5 items-center justify-center rounded-full bg-[#c1122f] px-1 text-[11px] font-black text-white">
            {staffFilter.length}
          </span>
        ) : null}
      </button>
      {partnerFilterOpen ? (
        <>
          <button type="button" aria-label="關閉夥伴篩選" className="fixed inset-0 z-40 cursor-default bg-black/20" onClick={() => setPartnerFilterOpen(false)} />
          <div className="absolute right-0 top-[calc(100%+8px)] z-50 w-[min(78vw,300px)] rounded-3xl border border-[#e8dcc8] bg-[#fffaf2] p-3 shadow-xl" role="dialog" aria-label="夥伴篩選">
            <div className="flex items-center justify-between px-1 pb-2">
              <p className="text-base font-black text-[#8a6a4a] sm:text-sm">夥伴篩選</p>
              <button type="button" aria-label="關閉" className="flex min-h-9 min-w-9 items-center justify-center rounded-full text-[#8a6a4a]" onClick={() => setPartnerFilterOpen(false)}>
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid max-h-[50vh] gap-1 overflow-y-auto">
              <button
                type="button"
                aria-pressed={!partnerFilterActive}
                onClick={() => { setStaffFilter([]); setSelectedId(null); }}
                className={cn("flex min-h-11 items-center justify-between rounded-2xl px-3 text-left text-sm font-bold", !partnerFilterActive ? "bg-[#f3e5d3] text-[#8a6a4a]" : "text-[#5b4636]")}
              >
                全部夥伴
                {!partnerFilterActive ? <Check className="h-4 w-4" /> : null}
              </button>
              {myStaffId ? (
                <button
                  type="button"
                  aria-pressed={staffFilter.length === 1 && staffFilter[0] === myStaffId}
                  onClick={() => { setStaffFilter([myStaffId]); setSelectedId(null); }}
                  className={cn("flex min-h-11 items-center justify-between rounded-2xl px-3 text-left text-sm font-bold", staffFilter.length === 1 && staffFilter[0] === myStaffId ? "bg-[#f3e5d3] text-[#8a6a4a]" : "text-[#5b4636]")}
                >
                  只看自己
                  {staffFilter.length === 1 && staffFilter[0] === myStaffId ? <Check className="h-4 w-4" /> : null}
                </button>
              ) : null}
              {staffRoster.map((partner) => {
                const checked = staffFilter.includes(partner.userId);
                return (
                  <label key={partner.userId} className={cn("flex min-h-11 cursor-pointer items-center gap-3 rounded-2xl px-3 text-sm font-bold", checked ? "bg-[#f3e5d3] text-[#8a6a4a]" : "text-[#5b4636]")}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => { toggleStaffFilter(partner.userId); setSelectedId(null); }}
                      className="h-5 w-5 shrink-0 accent-[#b08968]"
                    />
                    <span className="min-w-0 truncate">{partner.displayName}{partner.userId === myStaffId ? "（自己）" : ""}</span>
                  </label>
                );
              })}
            </div>
            <div className="flex gap-2 pt-3">
              <button type="button" disabled={!partnerFilterActive} onClick={() => { setStaffFilter([]); setSelectedId(null); }} className="min-h-11 flex-1 rounded-full border border-[#e8dcc8] bg-white px-3 text-sm font-bold text-[#8a6a4a] disabled:opacity-40">
                清除篩選
              </button>
              <button type="button" onClick={() => setPartnerFilterOpen(false)} className="min-h-11 flex-1 rounded-full bg-[#b08968] px-3 text-sm font-bold text-white">
                完成
              </button>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
  const iconBar = (
    <div className="flex max-w-full min-w-0 shrink flex-wrap items-center justify-end gap-2" aria-label="行事曆工具">
      {scopeTabs}
      {partnerFilter}
      <button type="button" aria-label={mobileMonthMode ? "切換日檢視" : "返回月曆"} title={mobileMonthMode ? "日檢視" : "月曆"} onClick={() => { setMobileMonthMode(!mobileMonthMode); setView(mobileMonthMode ? "day" : "month"); setSelectedId(null); setDayCardOpen(false); }} className="relative flex min-h-11 min-w-11 items-center justify-center rounded-full border border-[#e8dcc8] bg-white text-[#8a6a4a] min-[720px]:hidden">
        <CalendarDays className="h-5 w-5" />
        <span className="absolute bottom-0 right-0 flex h-5 min-w-5 items-center justify-center rounded-full bg-[#b08968] px-1 text-[10px] font-black text-white">{mobileMonthMode ? "月" : "日"}</span>
      </button>
      <Link href={canManageLeave ? "/staff/leave-management" : "/staff/my-leave"} aria-label={canManageLeave ? "排休管理" : "我的排休"} title={canManageLeave ? "排休管理" : "我的排休"} className="flex min-h-11 min-w-11 items-center justify-center rounded-full border border-[#e8dcc8] bg-white text-[#8a6a4a]">
        <Palmtree className="h-5 w-5" />
      </Link>
      <button type="button" aria-label="新增預約" title="新增預約" disabled={!createSurface.createEnabled} onClick={() => openCreate({ dateYmd: formatYmd(mobileDay), staffId: calendarScope === "mine" ? myStaffId || undefined : undefined })} className="flex min-h-11 min-w-11 items-center justify-center rounded-full bg-[#b08968] text-white shadow-sm disabled:opacity-50">
        <Plus className="h-6 w-6" />
      </button>
    </div>
  );
  const monthCalendar = (
    <section className="flex h-full min-h-0 w-full max-w-full min-w-0 flex-1 flex-col overflow-hidden rounded-[1.25rem] border border-[#e8dcc8] bg-[#faf3e7] shadow-sm [touch-action:pan-y]">
      <div className="flex shrink-0 items-center justify-between gap-1 px-2 py-1.5 sm:px-5 sm:py-3">
        <button type="button" aria-label="上個月" className="flex min-h-11 min-w-11 items-center justify-center rounded-full bg-white/70 text-[#8a6a4a]" onClick={() => goToDay(new Date(mobileDay.getFullYear(), mobileDay.getMonth() - 1, 1))}>
          <ChevronLeft className="h-5 w-5" />
        </button>
        <div className="text-center">
          <h2 className="text-xl font-black tracking-wide text-[#8a6a4a] sm:text-3xl">
            {mobileDay.getFullYear()} 年 {mobileDay.getMonth() + 1} 月
          </h2>
          
        </div>
        <div className="flex items-center gap-1">
          <button type="button" className="min-h-11 rounded-full bg-white/70 px-3 text-sm font-bold text-[#8a6a4a]" onClick={() => goToDay(new Date())}>今天</button>
          <button type="button" aria-label="下個月" className="flex min-h-11 min-w-11 items-center justify-center rounded-full bg-white/70 text-[#8a6a4a]" onClick={() => goToDay(new Date(mobileDay.getFullYear(), mobileDay.getMonth() + 1, 1))}>
            <ChevronRight className="h-5 w-5" />
          </button>
        </div>
      </div>
      <div className="grid w-full max-w-full shrink-0 grid-cols-[repeat(7,minmax(0,1fr))] text-center text-xs font-bold text-[#a08b74] sm:px-4">
        {["日", "一", "二", "三", "四", "五", "六"].map((name) => (
          <span key={name} className="min-w-0 border border-b-0 border-[#e8dcc8] bg-white/50 py-2 first:border-l last:border-r [&:not(:first-child)]:border-l-0">週{name}</span>
        ))}
      </div>
      <div className="grid min-h-0 w-full max-w-full flex-1 auto-rows-fr grid-cols-[repeat(7,minmax(0,1fr))] sm:px-4 sm:pb-4">
        {monthCells.map((date) => {
          const inMonth = date.getMonth() === mobileDay.getMonth();
          const dateKey = formatYmd(date);
          const rows = monthAppointments.filter(
            (item) => calendarAppointmentYmd(item.startAt, calendarRemoteReadPilot) === dateKey,
          );
          const overtimeRows = overtimeByDate.get(dateKey) ?? [];
          const hasWarning = rows.some((item) => conflictIds.has(item.id) || item.status === "DRAFT");
          const isToday = dateKey === formatYmd(new Date());
          const isSelected = dateKey === formatYmd(mobileDay);
          return (
            <button
              key={dateKey}
              type="button"
              disabled={!inMonth}
              onClick={() => { goToDay(date); setDayCardOpen(true); }}
              aria-label={`${dateKey}，${rows.length} 位客人${overtimeRows.length ? `，不加班 ${overtimeRows.map((r) => `${r.staffDisplayName}${r.cutoffTime ? ` 至 ${r.cutoffTime}` : ""}`).join("、")}` : ""}${hasWarning ? "，有衝突或待確認" : ""}`}
              className={cn(
                "flex h-full min-h-0 min-w-0 flex-col items-stretch overflow-hidden rounded-none border border-[#e8dcc8] p-1 text-left transition [&:not(:nth-child(7n+1))]:border-l-0 [&:nth-child(n+8)]:border-t-0 sm:min-h-[118px] sm:p-1.5",
                inMonth ? "bg-white/80" : "bg-[#faf3e7] opacity-35",
                isSelected && "relative z-10 bg-[#f3e5d3] shadow-[inset_0_0_0_2px_#b08968]",
              )}
            >
              <span className="flex items-center justify-between gap-0.5">
                <span className={cn("flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-sm font-black text-[#8a6a4a]", isToday && "bg-[#c1122f] text-white ring-2 ring-[#c1122f]/25")}>
                  {date.getDate()}
                </span>
                {hasWarning ? <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#c1122f]" aria-label="衝突或待確認" /> : null}
              </span>
              {rows.slice(0, 2).map((item) => (
                <span key={item.id} className="mt-1 block max-w-full truncate rounded-sm bg-[#f3e5d3] px-1 py-0.5 text-[10px] font-semibold leading-4 text-[#8a6a4a] sm:text-[11px]">
                  {calendarAppointmentHm(item.startAt, calendarRemoteReadPilot)} {item.customerName}
                </span>
              ))}
              {overtimeRows.slice(0, 2).map((row) => (
                <span key={row.id} className="mt-0.5 block min-w-0">
                  <span className="flex h-8 items-center justify-center sm:h-10" aria-hidden="true"><img src={overtimeStickerImage(row.sticker).src} alt="" className="max-h-full max-w-full object-contain" draggable={false} /></span>
                  <span className="block max-w-full truncate rounded-[3px] bg-[#a63d40] px-1 py-0.5 text-center text-[10px] font-bold leading-4 text-white sm:text-[11px]">
                    {row.staffDisplayName ? `${row.staffDisplayName} ` : ""}不加班{row.cutoffTime ? ` 至${row.cutoffTime}` : ""}
                  </span>
                </span>
              ))}
              {rows.length > 0 ? (
                <span className="mt-auto pt-1 text-center text-[10px] font-bold text-[#a08b74]">{rows.length} 位客人</span>
              ) : null}
            </button>
          );
        })}
      </div>
      {calendarRemoteReadPilot && monthRemoteState.status !== "data" ? (
        <p className="px-4 pb-3 text-center text-xs text-[#a08b74]">正在同步月曆預約資料…</p>
      ) : null}
    </section>
  );
  const selectedDayPanel = dayCardOpen ? (
    <div className="fixed inset-0 z-50 flex items-end justify-center min-[720px]:items-center min-[720px]:p-6" role="dialog" aria-modal="true" aria-label="當天預約卡牌">
      <button type="button" aria-label="關閉當天預約" className="absolute inset-0 cursor-default bg-black/35" onClick={() => setDayCardOpen(false)} />
      <section className="relative max-h-[84dvh] w-full max-w-full min-w-0 overflow-y-auto overscroll-contain rounded-t-[1.75rem] border border-[#e8dcc8] bg-white p-4 pb-8 shadow-2xl min-[720px]:max-w-lg min-[720px]:rounded-[1.75rem] sm:p-5" aria-label="當天預約">
        <div className="mx-auto mb-3 h-1.5 w-12 rounded-full bg-[#e8dcc8] min-[720px]:hidden" aria-hidden="true" />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-lg font-black text-[#8a6a4a]">{formatDayTitle(mobileDay)}</h3>
          <p className="text-xs font-medium text-[#a08b74]">{selectedDayRows.length} 位客人</p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" disabled={!createSurface.createEnabled} onClick={() => { setDayCardOpen(false); openCreate({ dateYmd: formatYmd(mobileDay), staffId: calendarScope === "mine" ? myStaffId || undefined : undefined }); }} className="min-h-11 rounded-full bg-[#b08968] px-4 text-sm font-bold text-white disabled:opacity-50">
            ＋ 新增預約
          </button>
          <button type="button" aria-label="關閉" onClick={() => setDayCardOpen(false)} className="flex min-h-11 min-w-11 items-center justify-center rounded-full border border-[#e8dcc8] bg-white text-[#8a6a4a]"><X className="h-5 w-5" /></button>
        </div>
      </div>
      {(overtimeByDate.get(formatYmd(mobileDay)) ?? []).map((row) => (
        <p key={row.id} className="mt-2 rounded-xl bg-[#faf3e7] px-3 py-2 text-sm font-bold text-[#8a6a4a]">
          <img src={overtimeStickerImage(row.sticker).src} alt={overtimeStickerImage(row.sticker).label} className="mr-2 inline-block h-9 max-w-16 object-contain align-middle" draggable={false} />{row.staffDisplayName || "夥伴"} 不加班{row.cutoffTime ? `（課程加緩衝至 ${row.cutoffTime}）` : ""}，晚間不可預約
        </p>
      ))}
      <p className="mt-2 text-sm">
        <Link href="/staff/my-leave" className="font-bold text-[#8a6a4a] underline">標記我的不加班 →</Link>
      </p>
      {selectedDayRows.length === 0 ? (
        <p className="py-8 text-center text-sm text-[#a08b74]">這天還沒有預約</p>
      ) : (
        <div className="mt-3 grid min-w-0 gap-2">
          {selectedDayRows.map((item) => {
            const warning = conflictIds.has(item.id) || item.status === "DRAFT";
            return (
              <button key={item.id} type="button" onClick={() => { setDayCardOpen(false); selectAppointment(item); }} className="flex min-h-14 w-full min-w-0 max-w-full items-center gap-3 overflow-hidden rounded-2xl bg-[#faf3e7] px-3 py-2.5 text-left">
                <span className="shrink-0 rounded-xl bg-[#f3e5d3] px-2 py-1 text-sm font-black tabular-nums text-[#8a6a4a]">
                  {calendarAppointmentHm(item.startAt, calendarRemoteReadPilot)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-bold text-[#5b4636]">{item.customerName}</span>
                  <span className="block truncate text-xs text-[#a08b74]">{item.serviceName} · {item.staffName} · {STATUS_LABEL[item.status]}</span>
                  {warning ? <span className="mt-0.5 flex items-center gap-1 text-xs font-bold text-[#c1122f]"><AlertTriangle className="h-3.5 w-3.5" />{conflictIds.has(item.id) ? "時間衝突，請確認" : "待確認預約"}</span> : null}
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-[#b08968]" />
              </button>
            );
          })}
        </div>
      )}
      </section>
    </div>
  ) : null;


  return (
    <div className="flex min-h-0 w-full max-w-full min-w-0 flex-1 flex-col gap-3 overflow-x-clip min-[720px]:gap-5">
      <div
        data-calendar-chrome
        className="hidden shrink-0 flex-col gap-3 min-[720px]:flex min-[720px]:flex-row min-[720px]:items-start min-[720px]:justify-between min-[720px]:gap-4"
      >
        <header data-calendar-header className="shrink-0 space-y-0.5">
          <h1 className="text-[1.75rem] font-semibold leading-none tracking-tight text-text">
            行事曆
          </h1>
          <p className="pt-1.5 text-[13px] text-secondary-text">
            {currentLocation?.name ?? "分店"} · 週工作量
          </p>
        </header>

        <div
          data-calendar-toolbar
          className="flex shrink-0 flex-wrap items-center gap-2 min-[720px]:justify-end"
        >
          <Button
            variant="outline"
            className="h-8 min-h-8 shrink-0 rounded-full px-3.5 text-[13px]"
            onClick={() => goToDay(new Date())}
          >
            今天
          </Button>
          <div className="flex min-w-0 items-center gap-0.5">
            <Button
              variant="ghost"
              className="h-8 min-h-8 min-w-8 shrink-0 rounded-full px-1.5"
              aria-label="上一段"
              onClick={() =>
                goToDay(view === "month" ? new Date(anchor.getFullYear(), anchor.getMonth() - 1, 1) : addDays(anchor, view === "week" ? -7 : -1))
              }
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <p className="min-w-0 truncate px-1 text-center text-[13px] font-medium tabular-nums text-text sm:px-1.5">
              {view === "month"
                ? `${anchor.getFullYear()} 年 ${anchor.getMonth() + 1} 月`
                : view === "week"
                  ? formatWeekTitle(weekStart)
                  : formatDayTitle(anchor)}
            </p>
            <Button
              variant="ghost"
              className="h-8 min-h-8 min-w-8 shrink-0 rounded-full px-1.5"
              aria-label="下一段"
              onClick={() =>
                goToDay(view === "month" ? new Date(anchor.getFullYear(), anchor.getMonth() + 1, 1) : addDays(anchor, view === "week" ? 7 : 1))
              }
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
          <div
            className="hidden items-center gap-1.5 min-[720px]:flex"
            role="group"
            aria-label="檢視模式"
          >
            {(["month", "day", "week"] as const).map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed={view === id}
                onClick={() => setViewPersisted(id)}
                className={cn(
                  "inline-flex h-8 min-h-8 items-center rounded-full px-3.5 text-[13px] font-medium transition-colors",
                  view === id
                    ? cn(CALENDAR_ROSE_FILL, "text-white")
                    : "border border-border bg-surface text-secondary-text hover:bg-primary-light/40",
                )}
              >
                {id === "month" ? "月" : id === "day" ? "日" : "週"}
              </button>
            ))}
          </div>
          <Button
            className={cn(
              "h-8 min-h-8 shrink-0 rounded-full px-3.5 text-[13px]",
              CALENDAR_ROSE_FILL,
              CALENDAR_ROSE_HOVER,
            )}
            onClick={() => openCreate()}
            disabled={!createSurface.createEnabled}
            aria-label={
              createSurface.createEnabled
                ? "新增預約"
                : appointmentRemoteWritePilot && remoteWrite.status === "denied"
                  ? "新增預約（沒有權限建立遠端預約）"
                  : calendarRemoteReadPilot
                    ? "新增預約（目前無法建立預約）"
                    : "新增預約"
            }
            title={
              createSurface.createEnabled
                ? undefined
                : appointmentRemoteWritePilot && remoteWrite.status === "denied"
                  ? "沒有權限建立遠端預約"
                  : calendarRemoteReadPilot
                    ? "目前無法建立預約"
                    : undefined
            }
          >
            <Plus className="h-3.5 w-3.5" />
            新增預約
          </Button>
        </div>
      </div>

      <div className="hidden min-[720px]:block">
      <StaffWorkloadFilter
        staff={staffRoster}
        workloads={workloadRows}
        total={totalLoad}
        selected={staffFilter}
        dayView={view === "day"}
        onToggle={toggleStaffFilter}
        onClear={() => setStaffFilter([])}
      />
      </div>

      {blockedMsg ? (
        <p
          className="rounded-2xl border border-[#E8DDD4] bg-[#F8F3EE] px-4 py-2.5 text-sm text-[#B07A4A]"
          role="status"
        >
          此時段不可預約 · {blockedMsg}
        </p>
      ) : null}

      {calendarRemoteReadPilot && remoteState.status === "loading" ? (
        <p className="text-[13px] text-secondary-text" role="status">
          讀取預約中…
        </p>
      ) : null}
      {calendarRemoteReadPilot && remoteState.status === "error" ? (
        <CalendarRemoteReadErrorFallback message={remoteState.message} />
      ) : null}
      {appointmentRemoteWritePilot && remoteWrite.status === "loading" ? (
        <p className="text-[13px] text-secondary-text" role="status">
          準備遠端建立…
        </p>
      ) : null}
      {appointmentRemoteWritePilot &&
      (remoteWrite.status === "denied" || remoteWrite.status === "error") ? (
        <p
          className="rounded-2xl border border-[#E8DDD4] bg-[#F8F3EE] px-4 py-2.5 text-sm text-[#B07A4A]"
          role="status"
        >
          {remoteWrite.message}
        </p>
      ) : null}
      {calendarRemoteReadPilot && unmappedStaffCount > 0 ? (
        <p
          data-calendar-unmapped-staff
          className="rounded-2xl border border-[#E8DDD4] bg-[#F8F3EE] px-4 py-2.5 text-sm text-[#B07A4A]"
          role="status"
        >
          {unmappedStaffCount} 筆預約無法對應美容師欄位
        </p>
      ) : null}

      {/* Mobile */}
      <div className={cn("box-border flex h-[calc(100dvh-10.5rem)] max-h-[calc(100dvh-10.5rem)] w-full max-w-full min-w-0 flex-col gap-2 overflow-x-clip min-[720px]:hidden", mobileMonthMode ? "overflow-hidden [touch-action:pan-y]" : "overflow-y-auto overscroll-contain pb-[calc(env(safe-area-inset-bottom)+2rem)] [touch-action:pan-x_pan-y]")}>
        <div className="flex w-full max-w-full min-w-0 shrink-0 items-center gap-2">
          <div className="flex h-11 min-w-0 flex-1 items-center rounded-full border border-[#e8dcc8] bg-white p-1" role="group" aria-label="行事曆範圍">
            {([["all", "客人預約"], ["mine", "所有人"]] as const).map(([id, label]) => (
              <button key={id} type="button" aria-pressed={calendarScope === id} aria-label={id === "all" ? "客人預約" : "所有人行事曆"} onClick={() => { setCalendarScope(id); setSelectedId(null); }} className={cn("flex h-9 min-w-0 flex-1 items-center justify-center truncate rounded-full px-2 text-sm font-black transition-colors", calendarScope === id ? "bg-[#b08968] text-white" : "text-[#8a6a4a]")}>
                {label}
              </button>
            ))}
          </div>
          {partnerFilter}
        </div>
        <div className="flex w-full max-w-full min-w-0 shrink-0 items-center gap-2" aria-label="行事曆工具">
          <button type="button" aria-label={mobileMonthMode ? "切換日檢視" : "返回月曆"} onClick={() => { setMobileMonthMode(!mobileMonthMode); setView(mobileMonthMode ? "day" : "month"); setSelectedId(null); setDayCardOpen(false); }} className="flex h-10 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-full border border-[#e8dcc8] bg-white px-2 text-[13px] font-bold text-[#8a6a4a]">
            <CalendarDays className="h-4 w-4 shrink-0" />
            <span className="truncate">{mobileMonthMode ? "日檢視" : "月曆"}</span>
          </button>
          <Link href={canManageLeave ? "/staff/leave-management" : "/staff/my-leave"} aria-label={canManageLeave ? "排休管理" : "我的排休"} className="flex h-10 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-full border border-[#e8dcc8] bg-white px-2 text-[13px] font-bold text-[#8a6a4a]">
            <Palmtree className="h-4 w-4 shrink-0" />
            <span className="truncate">{canManageLeave ? "排休管理" : "我的排休"}</span>
          </Link>
          <button type="button" aria-label="新增預約" disabled={!createSurface.createEnabled} onClick={() => openCreate({ dateYmd: formatYmd(mobileDay), staffId: calendarScope === "mine" ? myStaffId || undefined : undefined })} className="flex h-10 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-full bg-[#b08968] px-2 text-[13px] font-bold text-white shadow-sm disabled:opacity-50">
            <Plus className="h-4 w-4 shrink-0" />
            <span className="truncate">新增預約</span>
          </button>
        </div>
        {mobileMonthMode ? (
          <div className="flex min-h-0 flex-1 flex-col">{monthCalendar}</div>
        ) : null}
        {!mobileMonthMode ? (
          <>
            <button type="button" onClick={() => { setMobileMonthMode(true); setView("month"); setSelectedId(null); setDayCardOpen(false); }} className="flex min-h-12 w-full max-w-full min-w-0 shrink-0 items-center justify-center gap-1 rounded-full border border-[#e8dcc8] bg-white px-4 text-[15px] font-black text-[#8a6a4a] shadow-sm active:bg-[#faf3e7]"><ChevronLeft className="h-5 w-5 shrink-0" /><span className="truncate">返回月曆</span></button>
            <h2 className="w-full max-w-full min-w-0 shrink-0 truncate px-1 text-lg font-black text-[#5b4636]">{formatDayTitle(mobileDay)}</h2>
        <div className="grid w-full max-w-full min-w-0 shrink-0 grid-cols-[repeat(7,minmax(0,1fr))] gap-1" role="group" aria-label="選擇日期">
          {weekDays.map((day) => {
            const active = formatYmd(day) === formatYmd(mobileDay);
            const isToday = formatYmd(day) === formatYmd(new Date());
            return (
              <button key={formatYmd(day)} type="button" aria-pressed={active} aria-label={`${formatDayTitle(day)}${isToday ? "，今天" : ""}`} onClick={() => goToDay(day)}
                className={cn("flex min-h-[3.25rem] min-w-0 flex-col items-center justify-center gap-0.5 rounded-2xl border px-0.5 py-1.5 text-center", active ? "border-[#b08968] bg-[#b08968] text-white shadow-sm" : "border-[#e8dcc8] bg-white text-[#5b4636]", !active && isToday && "ring-2 ring-inset ring-[#c1122f]/50")}>
                <span className={cn("text-[11px] font-bold leading-none", active ? "text-white/85" : "text-[#a08b74]")}>週{WEEKDAY[day.getDay()]}</span>
                <span className="text-base font-black leading-none tabular-nums">{day.getDate()}</span>
                <span className={cn("h-1 w-1 rounded-full", isToday ? (active ? "bg-white" : "bg-[#c1122f]") : "bg-transparent")} aria-hidden="true" />
              </button>
            );
          })}
        </div>
        <CalendarRemoteReadErrorBoundary>
          <MobileStaffDayView
            day={mobileDay}
            organizationId={organization.id}
            locationId={locationId}
            staffList={visibleStaff}
            appointments={filteredAppointments}
            useTaipeiTime={calendarRemoteReadPilot}
            onSelect={selectAppointment}
            onEmptySlot={(staffId, hm) =>
              openCreate({
                staffId,
                dateYmd: formatYmd(mobileDay),
                startHm: hm,
              })
            }
            onBlockedSlot={setBlockedMsg}
          />
        </CalendarRemoteReadErrorBoundary>
        <Button
          fullWidth
          className="min-h-12 w-full max-w-full min-w-0 shrink-0"
          disabled={!createSurface.createEnabled}
          title={
            createSurface.createEnabled
              ? undefined
              : appointmentRemoteWritePilot && remoteWrite.status === "denied"
                ? "沒有權限建立遠端預約"
                : calendarRemoteReadPilot
                  ? "目前無法建立預約"
                  : undefined
          }
          onClick={() =>
            openCreate({
              staffId: mobileCreateStaffId,
              dateYmd: formatYmd(mobileDay),
            })
          }
        >
          ＋ 新增預約
        </Button>
          </>
        ) : null}
      </div>

      {/* Desktop / tablet workspace — calendar + inline Quick View, tops aligned */}
      <div
        data-calendar-workspace
        data-has-quickview={showQuickView ? "true" : "false"}
        className="hidden min-h-0 min-[720px]:flex min-[720px]:flex-1 min-[720px]:gap-4"
      >
        <div data-calendar-grid className="min-h-0 min-w-0 flex-1">
          {view === "month" ? (
            <div className="flex h-full min-h-[calc(100dvh-13rem)] w-full max-w-full min-w-0 flex-col gap-3">
              <div className="flex w-full max-w-full min-w-0 flex-wrap items-center justify-between gap-2"><p className="min-w-0 flex-1 truncate text-sm font-black text-[#8a6a4a]">{calendarScope === "all" ? "客人預約" : "所有人行事曆"}</p>{iconBar}</div>
              {monthCalendar}
            </div>
          ) : (
          <CalendarRemoteReadErrorBoundary>
            {view === "day" ? (
              <StaffDayGrid
                day={anchor}
                organizationId={organization.id}
                locationId={locationId}
                staff={visibleStaff}
                appointments={filteredAppointments}
                useTaipeiTime={calendarRemoteReadPilot}
                onSelect={selectAppointment}
                onEmptySlot={(staffId, hm) =>
                  openCreate({
                    staffId,
                    dateYmd: formatYmd(anchor),
                    startHm: hm,
                  })
                }
                onBlockedSlot={setBlockedMsg}
              />
            ) : (
              <WeekGrid
                days={weekDays}
                appointments={filteredAppointments}
                useTaipeiTime={calendarRemoteReadPilot}
                onSelect={selectAppointment}
                now={now}
              />
            )}
          </CalendarRemoteReadErrorBoundary>
          )}
        </div>
        {showQuickView && selected ? (
          <AppointmentQuickView
            item={selected}
            locationName={
              locations.find((l) => l.id === selected.locationId)?.name ??
              currentLocation?.name
            }
            readOnly={calendarRemoteReadPilot}
            allowRemoteCancel={allowRemoteCancel}
            allowRemoteEdit={createSurface.remoteCreate}
            useTaipeiTime={calendarRemoteReadPilot}
            treatmentRemoteReadPilot={treatmentRemoteReadPilot}
            commerceRemoteReadPilot={commerceRemoteReadPilot}
            allowCheckout={checkoutAllowed}
            paidAppointmentIds={paidAppointmentIds}
            onClose={() => setSelectedId(null)}
            onEdit={() => {
              if (calendarRemoteReadPilot && !createSurface.remoteCreate) return;
              setEditing(true);
            }}
            onRequestCancel={() => {
              if (allowRemoteCancel || !calendarRemoteReadPilot) {
                setCancelMode("cancel");
                setCancelTarget(selected);
              }
            }}
            onRequestNoShow={() => {
              if (allowRemoteCancel || !calendarRemoteReadPilot) {
                setCancelMode("no-show");
                setCancelTarget(selected);
              }
            }}
            onTransition={(status) => {
              if (calendarRemoteReadPilot) return;
              const next = transitionAppointmentStatus(
                organization.id,
                selected.id,
                status,
                membership?.userId,
              );
              setSelectedId(next.id);
            }}
          />
        ) : null}
      </div>

      {selectedDayPanel}

      {createSurface.remoteCreate && editing && selected ? (
        <RemoteAppointmentServiceEditor
          item={selected}
          onClose={() => setEditing(false)}
        />
      ) : null}

      {((createSurface.remoteCreate && creating) ||
        (createSurface.localCreate && (creating || editing))) ? (
        <AppointmentEditor
          organizationId={organization.id}
          locationId={locationId}
          locations={locations.map((l) => ({ id: l.id, name: l.name }))}
          initial={createSurface.localCreate && editing ? selected : null}
          prefill={creating ? prefill : null}
          actorId={membership?.userId}
          oneTimeWalkinEnabled={Boolean(oneTimeWalkinBooking && createSurface.remoteCreate)}
          remoteCreate={
            createSurface.remoteCreate && remoteWrite.status === "ready"
              ? {
                  customers: remoteWrite.catalog.customers,
                  services: remoteWrite.catalog.services,
                  staff: filterAppointmentWriteStaff(
                    remoteWrite.catalog.staff,
                    locationId,
                  ),
                }
              : undefined
          }
          onClose={() => {
            setCreating(false);
            setEditing(false);
            setPrefill(null);
          }}
          onSaved={() => {
            setCreating(false);
            setEditing(false);
            setPrefill(null);
            setSelectedId(null);
          }}
        />
      ) : null}

      {showQuickView && selected ? (
        <div className="min-[720px]:hidden">
          <AppointmentQuickView
            item={selected}
            locationName={
              locations.find((l) => l.id === selected.locationId)?.name ??
              currentLocation?.name
            }
            readOnly={calendarRemoteReadPilot}
            allowRemoteCancel={allowRemoteCancel}
            allowRemoteEdit={createSurface.remoteCreate}
            useTaipeiTime={calendarRemoteReadPilot}
            treatmentRemoteReadPilot={treatmentRemoteReadPilot}
            commerceRemoteReadPilot={commerceRemoteReadPilot}
            allowCheckout={checkoutAllowed}
            paidAppointmentIds={paidAppointmentIds}
            onClose={() => setSelectedId(null)}
            onEdit={() => {
              if (calendarRemoteReadPilot && !createSurface.remoteCreate) return;
              setEditing(true);
            }}
            onRequestCancel={() => {
              if (allowRemoteCancel || !calendarRemoteReadPilot) {
                setCancelMode("cancel");
                setCancelTarget(selected);
              }
            }}
            onRequestNoShow={() => {
              if (allowRemoteCancel || !calendarRemoteReadPilot) {
                setCancelMode("no-show");
                setCancelTarget(selected);
              }
            }}
            onTransition={(status) => {
              if (calendarRemoteReadPilot) return;
              const next = transitionAppointmentStatus(
                organization.id,
                selected.id,
                status,
                membership?.userId,
              );
              setSelectedId(next.id);
            }}
          />
        </div>
      ) : null}

      {cancelItem && (allowRemoteCancel || cancelSurface.localCancel) ? (
        <CancelAppointmentDialog
          item={cancelItem}
          mode={cancelMode}
          onClose={() => setCancelTarget(null)}
          onConfirm={async () => {
            if (allowRemoteCancel) {
              await submitCalendarRemoteAppointmentCancel({
                organizationId: organization.id,
                appointmentId: cancelItem.id,
                expectedUpdatedAt: cancelItem.updatedAt,
                customerId: cancelItem.customerId ?? undefined,
                locationId: cancelItem.locationId,
                startAt: cancelItem.startAt,
                status: cancelMode === "no-show" ? "NO_SHOW" : "CANCELLED",
                statusReason:
                  cancelMode === "no-show" ? "客人未到" : undefined,
              });
              setCancelTarget(null);
              setSelectedId(null);
              return;
            }
            if (!cancelSurface.localCancel) {
              throw new Error("Remote appointment cancel is unavailable");
            }
            transitionAppointmentStatus(
              organization.id,
              cancelItem.id,
              cancelMode === "no-show" ? "NO_SHOW" : "CANCELLED",
              membership?.userId,
            );
            setCancelTarget(null);
            setSelectedId(null);
          }}
        />
      ) : null}
    </div>
  );
}

function startOfDayLocal(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function StaffWorkloadFilter({
  staff,
  workloads,
  total,
  selected,
  dayView,
  onToggle,
  onClear,
}: {
  staff: StaffMembership[];
  workloads: ReturnType<typeof buildStaffWorkloadRows>;
  total: { count: number; hours: number };
  selected: string[];
  dayView: boolean;
  onToggle: (id: string) => void;
  onClear: () => void;
}) {
  if (staff.length === 0) return null;
  const byId = new Map(workloads.map((w) => [w.staffId, w]));

  return (
    <div
      data-calendar-workload
      className="flex shrink-0 gap-2 overflow-x-auto pb-0.5"
      role="group"
      aria-label="美容師篩選"
    >
      <button
        type="button"
        aria-pressed={selected.length === 0}
        onClick={onClear}
        className={cn(
          "flex h-[70px] shrink-0 flex-col justify-center rounded-2xl px-3.5 text-left transition-colors",
          selected.length === 0
            ? cn(CALENDAR_ROSE_FILL, "text-white")
            : "bg-surface text-text ring-1 ring-border hover:bg-primary-light/40",
        )}
      >
        <span className="block text-[13px] font-semibold leading-tight">
          全部美容師
        </span>
        <span className="mt-1.5 block text-[11px] leading-tight tabular-nums opacity-80">
          {total.count}筆 · {formatWorkloadHours(total.hours)}
        </span>
      </button>
      {staff.map((s) => {
        const active = selected.includes(s.userId);
        const load = byId.get(s.userId);
        return (
          <button
            key={s.userId}
            type="button"
            aria-pressed={active}
            onClick={() => onToggle(s.userId)}
            className={cn(
              "flex h-[70px] shrink-0 flex-col justify-center rounded-2xl px-3.5 text-left transition-colors",
              active
                ? cn(CALENDAR_ROSE_FILL, "text-white")
                : "bg-surface text-text ring-1 ring-border hover:bg-primary-light/40",
            )}
          >
            <span className="flex items-center gap-2">
              <span
                className={cn(
                  "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold",
                  active
                    ? "bg-white/20 text-white"
                    : "bg-primary/12 text-primary",
                )}
                aria-hidden
              >
                {s.displayName.slice(0, 1)}
              </span>
              <span className="text-[13px] font-semibold leading-tight">
                {s.displayName}
              </span>
            </span>
            <span className="mt-1.5 block pl-9 text-[11px] leading-tight tabular-nums opacity-80">
              {load?.count ?? 0}筆 · {formatWorkloadHours(load?.hours ?? 0)}
              {dayView && load?.scheduleKind === "time_off"
                ? " · 休假"
                : dayView && load?.scheduleKind === "not_scheduled"
                  ? " · 未排班"
                  : ""}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function RemoteAppointmentServiceEditor({
  item,
  onClose,
}: {
  item: ScheduleAppointment;
  onClose: () => void;
}) {
  const dialogRef = useDialogA11y(onClose);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-text/30 sm:items-center"
      role="dialog" aria-modal="true" aria-label="編輯預約">
      <button type="button" className="absolute inset-0" aria-label="關閉" onClick={onClose} />
      <Card ref={dialogRef} padding="lg" className="relative z-10 max-h-[90vh] w-full max-w-lg overflow-y-auto">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-text">編輯預約</h2>
          <Button variant="outline" onClick={onClose}>關閉</Button>
        </div>
        <OnsiteServiceAdjustment key={item.id} appointmentId={item.id} inEditor />
      </Card>
    </div>
  );
}

function AppointmentEditor({
  organizationId,
  locationId,
  locations,
  initial,
  prefill,
  actorId,
  oneTimeWalkinEnabled = false,
  remoteCreate,
  onClose,
  onSaved,
}: {
  organizationId: string;
  locationId: string;
  locations: Array<{ id: string; name: string }>;
  initial: ScheduleAppointment | null;
  prefill: CreatePrefill | null;
  actorId?: string;
  oneTimeWalkinEnabled?: boolean;
  remoteCreate?: {
    customers: Array<{ id: string; name: string; phone: string }>;
    services: Array<{ id: string; name: string; durationMinutes: number; priceMinor?: number; category?: string }>;
    staff: Array<{ id: string; name: string; locationIds?: string[]; role?: string }>;
  };
  onClose: () => void;
  onSaved: () => void;
}) {
  const dialogRef = useDialogA11y(onClose);
  const [remoteTick, setRemoteTick] = useState(0);
  const [remoteSubmission] = useState<AppointmentCreateSubmission<unknown> | null>(
    () =>
      remoteCreate
        ? new AppointmentCreateSubmission(allocateAppointmentWriteAppId())
        : null,
  );
  const remoteSaveDisabled = Boolean(
    remoteSubmission && appointmentWriteSaveDisabled(remoteSubmission.phase),
  );
  void remoteTick;
  const customers = remoteCreate
    ? remoteCreate.customers.map((c) => ({
        id: c.id,
        name: c.name,
        phone: c.phone,
      }))
    : localCustomerRepository.list({ organizationId });
  const services = remoteCreate
    ? remoteCreate.services
    : selectableServicesForBooking(
        getServicesForOrganization(organizationId),
        initial?.serviceId ?? prefill?.serviceId,
      );
  const [loc, setLoc] = useState(initial?.locationId ?? locationId);
  const staff = remoteCreate
    ? filterAppointmentWriteStaff(
        remoteCreate.staff.map((s) => ({
          id: s.id,
          name: s.name,
          locationIds: s.locationIds ?? [],
          role: s.role ?? "",
        })),
        loc,
      ).map((s) => ({ userId: s.id, displayName: s.name }))
    : staffOptionsForLocation(organizationId, loc);
  const [bookingMode, setBookingMode] = useState<"customer" | "walkin">(
    oneTimeWalkinEnabled ? "customer" : "customer",
  );
  const walkInMode = oneTimeWalkinEnabled && bookingMode === "walkin";
  const [customerId, setCustomerId] = useState(
    initial?.customerId ?? prefill?.customerId ?? "",
  );
  const [guestName, setGuestName] = useState("");
  const [guestPhone, setGuestPhone] = useState("");
  const [serviceId, setServiceId] = useState(
    initial?.serviceId ?? prefill?.serviceId ?? services[0]?.id ?? "",
  );
  const [staffId, setStaffId] = useState(
    initial?.staffId ?? prefill?.staffId ?? staff[0]?.userId ?? "",
  );
  const [date, setDate] = useState(
    initial
      ? formatYmd(new Date(initial.startAt))
      : (prefill?.dateYmd ?? formatYmd(new Date())),
  );
  const [start, setStart] = useState(
    initial
      ? formatHm(new Date(initial.startAt))
      : (prefill?.startHm ?? "14:00"),
  );
  const service = services.find((s) => s.id === serviceId);
  const [end, setEnd] = useState(() => {
    if (initial) return formatHm(new Date(initial.endAt));
    const startHm = prefill?.startHm ?? "14:00";
    const dateYmd = prefill?.dateYmd ?? formatYmd(new Date());
    const minutes = service?.durationMinutes ?? DEFAULT_SERVICE_DURATION_MINUTES;
    if (remoteCreate) {
      return utcIsoToTaipeiLocal(
        appointmentWriteRangeFromTaipei(dateYmd, startHm, minutes).endsAt,
      ).hm;
    }
    return formatHm(addMinutes(combineLocalDateTime(dateYmd, startHm), minutes));
  });
  const [customerNote, setCustomerNote] = useState(initial?.customerNote ?? "");
  const [internalNote, setInternalNote] = useState(initial?.internalNote ?? "");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");

  const [extraServices, setExtraServices] = useState<string[]>([]);
  const [selectedAddons, setSelectedAddons] = useState<string[]>([]);
  const multiRequest = useRef<{ requestId: string; payload: string } | null>(null);
  const [catalog, setCatalog] = useState<{
    scope: string;
    serviceIds: string[];
    addons: { id: string; name: string; price: number; minutes: number; allServices: boolean; serviceIds: string[] }[];
  } | null>(null);
  const catalogScope = `${loc}:${staffId}`;
  const multiCreate = Boolean(remoteCreate && !walkInMode && !initial);
  useEffect(() => {
    if (!multiCreate || !staffId || !loc) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ locationId: loc, staffId });
    void fetch(`/api/staff/multi-service-booking?${params}`, {
      signal: controller.signal, cache: "no-store",
    }).then(async response => {
      if (!response.ok) return;
      const result = await response.json();
      if (!controller.signal.aborted) setCatalog({ ...result, scope: catalogScope });
    }).catch(() => {});
    return () => controller.abort();
  }, [multiCreate, staffId, loc, catalogScope]);

  const activeCatalog = catalog?.scope === catalogScope ? catalog : null;
  const chosenServices = [serviceId, ...extraServices.filter(id => id !== serviceId)];
  const eligibleAddons = activeCatalog?.addons.filter(addon =>
    addon.allServices || addon.serviceIds.some(id => chosenServices.includes(id))) ?? [];
  const chosenAddons = eligibleAddons.filter(addon => selectedAddons.includes(addon.id));
  const hasMultipleItems = multiCreate && (extraServices.length > 0 || selectedAddons.length > 0);
  const bookedCourses = services.filter(item => chosenServices.includes(item.id));
  const totalMinutes = bookedCourses
    .reduce((sum, item) => sum + item.durationMinutes, 0)
    + chosenAddons.reduce((sum, item) => sum + item.minutes, 0);
  const totalPrice = bookedCourses
    .reduce((sum, item) => sum + (item.priceMinor ?? 0), 0)
    + chosenAddons.reduce((sum, item) => sum + item.price, 0);
  const multiEnd = hasMultipleItems && totalMinutes > 0 && date && start
    ? utcIsoToTaipeiLocal(appointmentWriteRangeFromTaipei(date, start, totalMinutes).endsAt).hm
    : end;

  const filteredCustomers = filterAppointmentWriteCustomers(customers, query);
  // 當天班表/休假/休息/不加班/既有預約：選了美容師與日期後讀取，
  // 顯示與送出驗證用同一套 booking-rules（10:00–20:30 預設開放、
  // 最後接客 19:00、課程+30 分緩衝、休假整天不可約）。
  const [formDay, setFormDay] = useState<BookingDayContext | null>(null);
  const [formDayFailed, setFormDayFailed] = useState(false);
  useEffect(() => {
    if (!staffId || !loc || !date) { setFormDay(null); setFormDayFailed(false); return; }
    const controller = new AbortController();
    const params = new URLSearchParams({ locationId: loc, from: date, to: date, staffId });
    void fetch(`/api/staff/no-overtime?${params}`, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        const result = await response.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (!response.ok || !result?.day) { setFormDay(null); setFormDayFailed(true); return; }
        setFormDayFailed(false);
        setFormDay({
          date,
          working: result.day.working ?? null,
          onLeave: Boolean(result.day.onLeave),
          noOvertime: Boolean(result.day.marker),
          noOvertimeCutoffTime: result.day.marker?.cutoffTime ?? result.day.cutoffTime ?? null,
          breaks: Array.isArray(result.day.breaks) ? result.day.breaks : [],
          existing: Array.isArray(result.day.existing) ? result.day.existing : [],
        });
      })
      .catch(() => { if (!controller.signal.aborted) { setFormDay(null); setFormDayFailed(true); } });
    return () => controller.abort();
  }, [staffId, loc, date]);

  const startAtIso = useMemo(
    () => combineLocalDateTime(date, start).toISOString(),
    [date, start],
  );
  const endAtIso = useMemo(
    () => combineLocalDateTime(date, end).toISOString(),
    [date, end],
  );

  const availability = useMemo(() => {
    if (remoteCreate) return null;
    if (!staffId || !loc || !date || !start || !end) return null;
    if (!(new Date(endAtIso) > new Date(startAtIso))) return null;
    return getStaffAvailability({
      organizationId,
      locationId: loc,
      staffId,
      startAt: startAtIso,
      endAt: endAtIso,
      ignoreAppointmentId: initial?.id,
      serviceId,
      appointments: listAppointments({ organizationId }),
      noOvertime: Boolean(formDay?.noOvertime),
      noOvertimeCutoffTime: formDay?.noOvertimeCutoffTime ?? null,
    });
  }, [
    organizationId,
    loc,
    staffId,
    startAtIso,
    endAtIso,
    initial?.id,
    serviceId,
    date,
    start,
    end,
    remoteCreate,
    formDay,
  ]);

  const bookingRule = useMemo(() => {
    if (!formDay || !date || !start) return null;
    const duration = hasMultipleItems ? totalMinutes : (service?.durationMinutes ?? DEFAULT_SERVICE_DURATION_MINUTES);
    if (!duration || duration <= 0) return null;
    const startIso = `${date}T${start}:00+08:00`;
    const endIso = new Date(Date.parse(startIso) + duration * 60000).toISOString();
    return evaluateBookingRules(formDay, startIso, endIso);
  }, [formDay, date, start, hasMultipleItems, totalMinutes, service]);

  const suggested = useMemo(() => {
    if (remoteCreate) return [];
    if (!loc || !date || !start || !end) return [];
    if (!(new Date(endAtIso) > new Date(startAtIso))) return [];
    return findAvailableStaff({
      organizationId,
      locationId: loc,
      startAt: startAtIso,
      endAt: endAtIso,
      serviceId,
      ignoreAppointmentId: initial?.id,
      appointments: listAppointments({ organizationId }),
    });
  }, [
    organizationId,
    loc,
    startAtIso,
    endAtIso,
    serviceId,
    initial?.id,
    date,
    start,
    end,
    remoteCreate,
  ]);

  function applyDuration(
    nextServiceId: string,
    nextStart: string,
    nextDate: string,
  ) {
    const svc = services.find((s) => s.id === nextServiceId);
    const minutes =
      svc?.durationMinutes ?? DEFAULT_SERVICE_DURATION_MINUTES;
    if (remoteCreate) {
      const range = appointmentWriteRangeFromTaipei(nextDate, nextStart, minutes);
      setEnd(utcIsoToTaipeiLocal(range.endsAt).hm);
      return;
    }
    setEnd(
      formatHm(
        addMinutes(combineLocalDateTime(nextDate, nextStart), minutes),
      ),
    );
  }

  async function save() {
    setError("");
    if (!serviceId || !staffId || !loc || !date || !start || !end) {
      setError(
        walkInMode
          ? "請完整填寫客人、服務、美容師、分店與時間"
          : "請完整填寫顧客、服務、美容師、分店與時間",
      );
      return;
    }
    if (!walkInMode && !customerId) {
      setError("請完整填寫顧客、服務、美容師、分店與時間");
      return;
    }
    if (walkInMode && (!guestName.trim() || !guestPhone.trim())) {
      setError("請填寫一次性預約的客人姓名與電話");
      return;
    }
    // Booking rules gate for every create path (remote single, multi,
    // local): display and submit use the same evaluation, no override.
    if (remoteCreate && formDayFailed) {
      setError("無法確認當天班表與不加班標記，未建立預約，請重新整理後再試。");
      return;
    }
    if (bookingRule && !bookingRule.ok) {
      setError(bookingRule.messages.join("；"));
      return;
    }
    if (remoteCreate) {
      if (!remoteSubmission) {
        setError(appointmentWriteUserMessage(new Error("missing submission")));
        return;
      }
      if (appointmentWriteSaveDisabled(remoteSubmission.phase)) {
        return;
      }
      const durationMinutes =
        services.find((s) => s.id === serviceId)?.durationMinutes ??
        DEFAULT_SERVICE_DURATION_MINUTES;
      const multiInput = hasMultipleItems ? {
        customerId, locationId: loc, serviceIds: chosenServices, staffId,
        start: `${date}T${start}:00+08:00`,
        addonIds: chosenAddons.map(addon => addon.id), customerNote, internalNote,
      } : null;
      const multiPayload = multiInput ? JSON.stringify(multiInput) : null;
      if (multiRequest.current && multiRequest.current.payload !== multiPayload) {
        setError("上一筆預約結果未確認。請恢復原本的顧客、時間、課程及備註後重試，或先查看行事曆。");
        return;
      }
      if (hasMultipleItems && !multiRequest.current) {
        if (!activeCatalog || chosenServices.some(id => !activeCatalog.serviceIds.includes(id))
          || chosenAddons.length !== selectedAddons.length) {
          setError("所選美容師無法提供其中一項課程或加購，請重新選擇。");
          return;
        }
        if (totalMinutes > 480) {
          setError("主課程與加購合計不可超過 480 分鐘。");
          return;
        }
      }
      const result = await remoteSubmission.submit(async (appointmentId) => {
        if (multiInput && multiPayload) {
          const retrying = multiRequest.current !== null;
          const { requestId } = multiRequest.current ??= { requestId: crypto.randomUUID(), payload: multiPayload };
          const response = await fetch("/api/staff/multi-service-booking", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...multiInput, requestId }),
          });
          const data = await response.json().catch(() => null);
          if (!response.ok) {
            const code = data?.error;
            if (response.status < 500 && isStaffMultiServiceBookingErrorCode(code)) {
              if (!retrying && !code.startsWith("IDEMPOTENCY_")) multiRequest.current = null;
              throw new StaffMultiServiceBookingError(code);
            }
            throw new StaffMultiServiceBookingError("BOOKING_UNAVAILABLE");
          }
          if (typeof data?.appointmentId !== "string")
            throw new StaffMultiServiceBookingError("BOOKING_UNAVAILABLE");
          return data;
        }
        return submitCalendarRemoteAppointmentCreate({
          organizationId,
          locationId: loc,
          customerId: walkInMode ? undefined : customerId,
          serviceId,
          staffId,
          appointmentId,
          dateYmd: date,
          startHm: start,
          durationMinutes,
          customerNote: customerNote || undefined,
          internalNote: internalNote || undefined,
          bookingOrigin: walkInMode ? "WALK_IN_ONCE" : "CUSTOMER",
          guestName: walkInMode ? guestName : undefined,
          guestPhone: walkInMode ? guestPhone : undefined,
        });
      });
      setRemoteTick((n) => n + 1);
      if (result === "success") {
        onSaved();
        return;
      }
      if (result === "error") {
        setError(remoteSubmission.error instanceof StaffMultiServiceBookingError
          ? remoteSubmission.error.message : appointmentWriteUserMessage(remoteSubmission.error));
      }
      return;
    }
    if (walkInMode) {
      setError("一次性預約僅支援遠端寫入試點");
      return;
    }
    if (!(new Date(endAtIso) > new Date(startAtIso))) {
      setError("結束時間必須晚於開始時間");
      return;
    }
    if (availability && !availability.available) {
      setError(describeAvailability(availability));
      return;
    }
    try {
      const payload = {
        locationId: loc,
        customerId,
        serviceId,
        staffId,
        startAt: startAtIso,
        endAt: endAtIso,
        customerNote,
        internalNote,
        createdBy: actorId,
        updatedBy: actorId,
        allowConflict: false,
      };
      if (initial) updateAppointment(organizationId, initial.id, payload);
      else createAppointment(organizationId, payload);
      onSaved();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message.replace(/^(CONFLICT|UNAVAILABLE):/, "")
          : "無法儲存",
      );
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 box-border flex w-full max-w-[100dvw] items-stretch justify-center overflow-x-clip bg-text/30 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <button
        type="button"
        className="absolute inset-0"
        aria-label="關閉"
        onClick={onClose}
      />
      <Card
        ref={dialogRef}
        padding="lg"
        className="relative z-10 box-border flex h-[100dvh] max-h-[100dvh] w-full max-w-full min-w-0 flex-col overflow-x-clip overflow-y-hidden rounded-none border-0 !p-0 [touch-action:pan-y] sm:h-auto sm:max-h-[92dvh] sm:max-w-lg sm:rounded-3xl"
      >
        <div className="box-border flex w-full max-w-full min-w-0 shrink-0 items-center justify-between gap-3 overflow-x-clip border-b-2 border-[#e8dcc8] bg-[#faf3e7] px-4 py-3.5 sm:px-6">
          <h2 className="min-w-0 truncate text-lg font-bold text-[#5b4636]">
            {remoteCreate ? "新增預約" : initial ? "編輯預約" : "新增預約"}
          </h2>
          <button type="button" aria-label="關閉" onClick={onClose}
            className="grid size-12 shrink-0 place-items-center rounded-2xl border-2 border-[#d8c3a5] bg-[#fffaf2] text-[#8a6a4a]">
            <X size={20} aria-hidden />
          </button>
        </div>
        <div className="box-border min-h-0 w-full max-w-full min-w-0 flex-1 space-y-5 overflow-x-clip overflow-y-auto overscroll-contain px-4 py-5 [touch-action:pan-y] sm:px-6">
          <label className="block w-full max-w-full min-w-0 text-[15px] font-semibold leading-snug text-[#6b5540]">
            分店
            <select
              className="mt-2 box-border h-14 min-h-14 w-full max-w-full min-w-0 rounded-2xl border-2 border-[#d8c3a5] bg-[#fffaf2] px-4 text-base leading-normal text-[#5b4636] outline-none focus:border-[#b08968] focus:ring-4 focus:ring-[#b08968]/15 disabled:opacity-70"
              value={loc}
              disabled={Boolean(remoteCreate)}
              onChange={(e) => setLoc(e.target.value)}
            >
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
          {oneTimeWalkinEnabled ? (
            <fieldset className="w-full max-w-full min-w-0 space-y-3">
              <legend className="mb-3 text-[15px] font-semibold leading-snug text-[#6b5540]">預約類型</legend>
              <div className="flex w-full max-w-full min-w-0 gap-3">
                <button
                  type="button"
                  aria-pressed={!walkInMode}
                  className={`box-border min-h-14 min-w-0 flex-1 rounded-2xl border-2 px-3 text-base font-semibold ${
                    !walkInMode
                      ? "border-[#b08968] bg-[#f3e5d3] text-[#5b4636]"
                      : "border-[#d8c3a5] bg-[#fffaf2] text-[#6b5540]"
                  }`}
                  onClick={() => setBookingMode("customer")}
                >
                  既有顧客
                </button>
                <button
                  type="button"
                  aria-pressed={walkInMode}
                  className={`box-border min-h-14 min-w-0 flex-1 rounded-2xl border-2 px-3 text-base font-semibold ${
                    walkInMode
                      ? "border-[#b08968] bg-[#f3e5d3] text-[#5b4636]"
                      : "border-[#d8c3a5] bg-[#fffaf2] text-[#6b5540]"
                  }`}
                  onClick={() => setBookingMode("walkin")}
                >
                  一次性預約
                </button>
              </div>
              {walkInMode ? (
                <p className="break-words text-[13px] leading-relaxed text-secondary-text">
                  不會建立顧客資料，也不會綁定 LINE。僅記錄本次姓名與電話。
                </p>
              ) : null}
            </fieldset>
          ) : null}
          {walkInMode ? (
            <>
              <label className="block w-full max-w-full min-w-0 text-[15px] font-semibold leading-snug text-[#6b5540]">
                客人姓名
                <input
                  className="mt-2 box-border h-14 min-h-14 w-full max-w-full min-w-0 rounded-2xl border-2 border-[#d8c3a5] bg-[#fffaf2] px-4 text-base leading-normal text-[#5b4636] outline-none focus:border-[#b08968] focus:ring-4 focus:ring-[#b08968]/15 disabled:opacity-70"
                  value={guestName}
                  onChange={(e) => setGuestName(e.target.value)}
                  placeholder="現場客人姓名"
                  maxLength={80}
                />
              </label>
              <label className="block w-full max-w-full min-w-0 text-[15px] font-semibold leading-snug text-[#6b5540]">
                聯絡電話
                <input
                  className="mt-2 box-border h-14 min-h-14 w-full max-w-full min-w-0 rounded-2xl border-2 border-[#d8c3a5] bg-[#fffaf2] px-4 text-base leading-normal text-[#5b4636] outline-none focus:border-[#b08968] focus:ring-4 focus:ring-[#b08968]/15 disabled:opacity-70"
                  value={guestPhone}
                  onChange={(e) => setGuestPhone(e.target.value)}
                  placeholder="09xxxxxxxx"
                  inputMode="tel"
                />
              </label>
            </>
          ) : (
            <>
              <label className="block w-full max-w-full min-w-0 text-[15px] font-semibold leading-snug text-[#6b5540]">
                搜尋顧客
                <input
                  className="mt-2 box-border h-14 min-h-14 w-full max-w-full min-w-0 rounded-2xl border-2 border-[#d8c3a5] bg-[#fffaf2] px-4 text-base leading-normal text-[#5b4636] outline-none focus:border-[#b08968] focus:ring-4 focus:ring-[#b08968]/15 disabled:opacity-70"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="姓名或電話"
                />
              </label>
              <label className="block w-full max-w-full min-w-0 text-[15px] font-semibold leading-snug text-[#6b5540]">
                顧客
                <select
                  aria-invalid={Boolean(error) && !customerId}
                  className="mt-2 box-border h-14 min-h-14 w-full max-w-full min-w-0 rounded-2xl border-2 border-[#d8c3a5] bg-[#fffaf2] px-4 text-base leading-normal text-[#5b4636] outline-none focus:border-[#b08968] focus:ring-4 focus:ring-[#b08968]/15 disabled:opacity-70"
                  value={customerId}
                  onChange={(e) => setCustomerId(e.target.value)}
                >
                  <option value="">選擇顧客</option>
                  {filteredCustomers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} · {c.phone}
                    </option>
                  ))}
                </select>
              </label>
              {remoteCreate ? null : (
                <Link
                  href="/staff/customers/new"
                  className="inline-flex min-h-12 max-w-full items-center rounded-2xl px-2 text-[15px] font-semibold text-[#8a6a4a]"
                >
                  建立新客戶
                </Link>
              )}
            </>
          )}
          <label className="block w-full max-w-full min-w-0 text-[15px] font-semibold leading-snug text-[#6b5540]">
            服務
            <select
              className="mt-2 box-border h-14 min-h-14 w-full max-w-full min-w-0 rounded-2xl border-2 border-[#d8c3a5] bg-[#fffaf2] px-4 text-base leading-normal text-[#5b4636] outline-none focus:border-[#b08968] focus:ring-4 focus:ring-[#b08968]/15 disabled:opacity-70"
              value={serviceId}
              onChange={(e) => {
                setServiceId(e.target.value);
                setExtraServices(current => current.filter(id => id !== e.target.value));
                setSelectedAddons([]);
                applyDuration(e.target.value, start, date);
              }}
            >
              {services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} · {s.durationMinutes}分
                  {typeof s.priceMinor === "number" ? ` · NT$${s.priceMinor}` : ""}
                </option>
              ))}
            </select>
          </label>
          {multiCreate && activeCatalog && (
            <div className="w-full max-w-full min-w-0 space-y-4 overflow-x-clip text-sm">
              <AdditionalCoursePicker
                courses={services.filter(item => item.id !== serviceId &&
                  (activeCatalog.serviceIds.includes(item.id) || extraServices.includes(item.id)))}
                selected={extraServices}
                onToggle={id => {
                  setExtraServices(current => current.includes(id)
                    ? current.filter(item => item !== id)
                    : current.length < 11 && activeCatalog.serviceIds.includes(id) ? [...current, id] : current);
                  setSelectedAddons([]);
                }}
              />
              {eligibleAddons.length > 0 && (
                <fieldset className="w-full max-w-full min-w-0 space-y-3">
                  <legend className="mb-3 text-[15px] font-semibold leading-snug text-[#6b5540]">加購服務</legend>
                  {eligibleAddons.map(item => (
                    <label key={item.id} className="box-border flex min-h-[68px] w-full max-w-full min-w-0 cursor-pointer items-center gap-3.5 rounded-3xl border-2 border-[#d8c3a5] bg-[#fffaf2] px-4 py-3.5">
                      <input type="checkbox" className="size-6 shrink-0 accent-[#b08968]" checked={selectedAddons.includes(item.id)}
                        disabled={!selectedAddons.includes(item.id) && selectedAddons.length >= 20}
                        onChange={event => setSelectedAddons(current => event.target.checked
                          ? [...current, item.id] : current.filter(id => id !== item.id))} />
                      <span className="min-w-0 flex-1 break-words text-[15px] font-medium leading-snug text-[#5b4636]">{item.name}</span>
                      <span className="max-w-[42%] shrink-0 break-words text-right text-[13px] leading-snug text-secondary-text">{item.minutes} 分 · NT$ {item.price}</span>
                    </label>
                  ))}
                </fieldset>
              )}
              <p className="box-border w-full max-w-full min-w-0 break-words rounded-3xl border-2 border-[#e8dcc8] bg-[#faf3e7] px-4 py-3.5 text-[15px] font-semibold leading-relaxed text-[#5b4636]" aria-live="polite">
                {bookedCourses.length} 項主課程 · {totalMinutes} 分鐘 · NT$ {totalPrice.toLocaleString("zh-TW")}
              </p>
            </div>
          )}
          <label className="block w-full max-w-full min-w-0 text-[15px] font-semibold leading-snug text-[#6b5540]">
            美容師
            <select
              className="mt-2 box-border h-14 min-h-14 w-full max-w-full min-w-0 rounded-2xl border-2 border-[#d8c3a5] bg-[#fffaf2] px-4 text-base leading-normal text-[#5b4636] outline-none focus:border-[#b08968] focus:ring-4 focus:ring-[#b08968]/15 disabled:opacity-70"
              value={staffId}
              onChange={(e) => { setStaffId(e.target.value); setExtraServices([]); setSelectedAddons([]); }}
            >
              {staff.map((s) => (
                <option key={s.userId} value={s.userId}>
                  {s.displayName}
                </option>
              ))}
            </select>
          </label>
          {suggested.length > 0 ? (
            <div className="box-border w-full max-w-full min-w-0 overflow-x-clip rounded-3xl border-2 border-[#e8dcc8] bg-[#faf3e7] px-4 py-3.5">
              <p className="text-[13px] font-semibold text-[#6b5540]">可預約美容師</p>
              <div className="mt-2.5 flex max-w-full flex-wrap gap-2.5">
                {suggested.map((s) => (
                  <button
                    key={s.staffId}
                    type="button"
                    className="box-border min-h-12 max-w-full break-words rounded-2xl border-2 border-[#d8c3a5] bg-[#fffaf2] px-4 text-[15px] font-medium text-[#5b4636]"
                    onClick={() => setStaffId(s.staffId)}
                  >
                    {s.displayName}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          <style>{`
            .staff-datetime-input { text-align: center; }
            .staff-datetime-input::-webkit-date-and-time-value { text-align: center; line-height: 3.5rem; margin: 0; }
            .staff-datetime-input::-webkit-datetime-edit { display: flex; justify-content: center; align-items: center; height: 100%; padding: 0; }
            .staff-datetime-input::-webkit-datetime-edit-fields-wrapper { display: flex; justify-content: center; align-items: center; }
          `}</style>
          <div className="box-border flex w-full max-w-full min-w-0 flex-wrap gap-x-4 gap-y-5 overflow-x-clip">
            <label className="box-border block w-full max-w-full min-w-0 flex-[1_1_100%] overflow-x-clip text-[15px] font-semibold leading-snug text-[#6b5540] sm:flex-[1_1_0%]">
              日期
              <input
                type="date"
                className="staff-datetime-input mt-2 block h-14 min-h-14 w-full max-w-full min-w-0 appearance-none rounded-2xl border-2 border-[#d8c3a5] bg-[#fffaf2] px-3 py-0 text-center text-base leading-[3.5rem] text-[#5b4636] outline-none [box-sizing:border-box] [-webkit-appearance:none] focus:border-[#b08968] focus:ring-4 focus:ring-[#b08968]/15 disabled:opacity-70"
                value={date}
                onChange={(e) => {
                  setDate(e.target.value);
                  applyDuration(serviceId, start, e.target.value);
                }}
              />
            </label>
            <label className="box-border block min-w-0 max-w-full flex-[1_1_0%] overflow-x-clip text-[15px] font-semibold leading-snug text-[#6b5540]">
              開始
              <input
                type="time"
                step={1800}
                min="10:00"
                max="19:00"
                className="staff-datetime-input mt-2 block h-14 min-h-14 w-full max-w-full min-w-0 appearance-none rounded-2xl border-2 border-[#d8c3a5] bg-[#fffaf2] px-3 py-0 text-center text-base leading-[3.5rem] text-[#5b4636] outline-none [box-sizing:border-box] [-webkit-appearance:none] focus:border-[#b08968] focus:ring-4 focus:ring-[#b08968]/15 disabled:opacity-70"
                value={start}
                onChange={(e) => {
                  setStart(e.target.value);
                  applyDuration(serviceId, e.target.value, date);
                }}
              />
            </label>
            <label className="box-border block min-w-0 max-w-full flex-[1_1_0%] overflow-x-clip text-[15px] font-semibold leading-snug text-[#6b5540]">
              結束
              <input
                type="time"
                step={1800}
                className="staff-datetime-input mt-2 block h-14 min-h-14 w-full max-w-full min-w-0 appearance-none rounded-2xl border-2 border-[#d8c3a5] bg-[#fffaf2] px-3 py-0 text-center text-base leading-[3.5rem] text-[#5b4636] outline-none [box-sizing:border-box] [-webkit-appearance:none] focus:border-[#b08968] focus:ring-4 focus:ring-[#b08968]/15 disabled:opacity-70"
                value={multiEnd}
                disabled={Boolean(remoteCreate)}
                onChange={(e) => setEnd(e.target.value)}
              />
            </label>
          </div>
          {availability ? (
            <p
              className={cn(
                "box-border w-full max-w-full min-w-0 break-words rounded-2xl border-2 px-4 py-3 text-[15px] leading-relaxed",
                availability.available
                  ? "border-[#e8dcc8] bg-[#faf3e7] text-secondary-text"
                  : "border-[#d8c3a5] bg-[#fffaf2] text-[#B07A4A]",
              )}
              role={availability.available ? undefined : "alert"}
            >
              {describeAvailability(availability)}
            </p>
          ) : null}
          {formDayFailed ? (
            <p className="box-border w-full max-w-full min-w-0 break-words rounded-2xl border-2 border-[#d8c3a5] bg-[#fffaf2] px-4 py-3 text-[15px] font-bold leading-relaxed text-[#B07A4A]" role="alert">
              無法確認當天班表與不加班標記，暫時不能建立預約，請重新整理後再試。
            </p>
          ) : bookingRule ? (
            <p className={cn("box-border w-full max-w-full min-w-0 break-words rounded-2xl border-2 px-4 py-3 text-[15px] font-bold leading-relaxed", bookingRule.ok ? "border-[#e8dcc8] bg-[#faf3e7] text-[#8a6a4a]" : "border-[#d8c3a5] bg-[#fffaf2] text-[#B07A4A]")} role={bookingRule.ok ? undefined : "alert"}>
              {bookingRule.ok
                ? `可預約：上班日 ${bookingRule.window?.start ?? "10:00"}–${bookingRule.window?.close ?? "20:30"}（最後接客 19:00，課程後留 30 分鐘緩衝）${formDay?.noOvertime ? "；這天已標記不加班，晚間已關閉" : ""}。`
                : bookingRule.messages.join("；")}
            </p>
          ) : null}
          <label className="block w-full max-w-full min-w-0 text-[15px] font-semibold leading-snug text-[#6b5540]">
            客人備註
            <textarea
              className="mt-2 box-border min-h-[104px] w-full max-w-full min-w-0 resize-y rounded-2xl border-2 border-[#d8c3a5] bg-[#fffaf2] px-4 py-3.5 text-base leading-relaxed text-[#5b4636] outline-none focus:border-[#b08968] focus:ring-4 focus:ring-[#b08968]/15"
              rows={2}
              value={customerNote}
              onChange={(e) => setCustomerNote(e.target.value)}
            />
          </label>
          <label className="block w-full max-w-full min-w-0 text-[15px] font-semibold leading-snug text-[#6b5540]">
            內部備註
            <textarea
              className="mt-2 box-border min-h-[104px] w-full max-w-full min-w-0 resize-y rounded-2xl border-2 border-[#d8c3a5] bg-[#fffaf2] px-4 py-3.5 text-base leading-relaxed text-[#5b4636] outline-none focus:border-[#b08968] focus:ring-4 focus:ring-[#b08968]/15"
              rows={2}
              value={internalNote}
              onChange={(e) => setInternalNote(e.target.value)}
            />
          </label>
          {error ? (
            <p className="box-border w-full max-w-full min-w-0 break-words rounded-2xl border-2 border-[#d8c3a5] bg-[#fffaf2] px-4 py-3 text-[15px] leading-relaxed text-[#B07A4A]" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <div className="box-border flex w-full max-w-full min-w-0 shrink-0 gap-3 overflow-x-clip border-t-2 border-[#e8dcc8] bg-[#faf3e7] px-4 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] sm:px-6">
          <Button variant="outline" className="box-border min-h-14 min-w-0 flex-1 rounded-2xl border-2 border-[#d8c3a5] bg-[#fffaf2] text-base font-bold text-[#6b5540]" onClick={onClose}>
            取消
          </Button>
          <Button
            className="box-border min-h-14 min-w-0 flex-1 rounded-2xl text-base font-bold"
            disabled={remoteSaveDisabled}
            onClick={() => void save()}
          >
            儲存
          </Button>
        </div>
      </Card>
    </div>
  );
}
