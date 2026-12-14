import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { CALENDAR_REMOTE_READ_PILOT_ENV } from "./calendar-remote-read-flag";
import {
  APPOINTMENT_REMOTE_WRITE_PILOT_ENV,
  AppointmentWriteCreateOnlyError,
  AppointmentWritePilotDeniedError,
  assertAppointmentWriteCancelRole,
  assertAppointmentWritePilotOwner,
  createAuthenticatedAppointmentWritePersistence,
  isAppointmentRemoteWritePilotEnabled,
  refuseAppointmentWriteMutation,
  runAuthenticatedAppointmentWriteCreate,
  type AppointmentWriteClient,
} from "./appointment-remote-write-pilot";
import { FUTURE_QA_APPOINTMENT } from "./remote-readiness";
import {
  emitAppointmentRemoteWriteRefresh,
  getAppointmentRemoteWriteRevision,
  resetAppointmentRemoteWriteRevisionForTests,
} from "./appointment-write-refresh";
import type {
  IdentityQueryBuilder,
  IdentityQueryResult,
} from "@/lib/persistence/authenticated-identity-catalog";
import type { AppointmentQueryBuilder, AppointmentQueryResult } from "@/lib/persistence/authenticated-appointment-store";
import { getPersistenceDriver } from "@/lib/persistence/driver";

const BOOKING_DAY_OK = {
  bookingDayLoader: async ({ date }: { date: string }) => ({
    date,
    working: { isWorking: true, startTime: "10:00", endTime: "18:00" },
    onLeave: false,
    noOvertime: false,
    breaks: [],
    existing: [],
  }),
};

const AUTH_UUID = "cd037b07-d6fe-49a3-91eb-9735ec65665c";

type Row = Record<string, unknown>;
type FilterOp = "eq" | "in" | "gte" | "lte" | "gt" | "lt";

class FakeQuery implements IdentityQueryBuilder, AppointmentQueryBuilder {
  constructor(
    private readonly rows: Row[],
    private readonly filters: Array<{
      column: string;
      value?: string;
      values?: string[];
      op?: FilterOp;
    }> = [],
    private readonly pendingInsert: Row | null = null,
    private readonly write: ((row: Row) => void) | null = null,
  ) {}

  eq(column: string, value: string): this {
    return new FakeQuery(
      this.rows,
      [...this.filters, { column, value, op: "eq" }],
      this.pendingInsert,
      this.write,
    ) as this;
  }

  in(column: string, values: string[]): this {
    return new FakeQuery(this.rows, [...this.filters, { column, values, op: "in" }]) as this;
  }

  gte(column: string, value: string): this {
    return new FakeQuery(this.rows, [...this.filters, { column, value, op: "gte" }]) as this;
  }

  lte(column: string, value: string): this {
    return new FakeQuery(this.rows, [...this.filters, { column, value, op: "lte" }]) as this;
  }

  gt(column: string, value: string): this {
    return new FakeQuery(this.rows, [...this.filters, { column, value, op: "gt" }]) as this;
  }

  lt(column: string, value: string): this {
    return new FakeQuery(this.rows, [...this.filters, { column, value, op: "lt" }]) as this;
  }

  select(): this {
    return this;
  }

  then<TResult1 = IdentityQueryResult & AppointmentQueryResult, TResult2 = never>(
    onfulfilled?:
      | ((value: IdentityQueryResult & AppointmentQueryResult) => TResult1 | PromiseLike<TResult1>)
      | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    if (this.pendingInsert && this.write) {
      this.write(this.pendingInsert);
      return Promise.resolve({ data: [this.pendingInsert], error: null }).then(
        onfulfilled,
        onrejected,
      );
    }
    const data = this.rows.filter((row) =>
      this.filters.every((filter) => {
        if (filter.values) return filter.values.includes(String(row[filter.column]));
        return String(row[filter.column]) === String(filter.value);
      }),
    );
    return Promise.resolve({ data, error: null }).then(onfulfilled, onrejected);
  }
}

function validTables(
  role = "OWNER",
  actorStaffId: string = FUTURE_QA_APPOINTMENT.staffAppId,
): Record<string, Row[]> {
  const memberships: Row[] = [
    {
      id: actorStaffId === FUTURE_QA_APPOINTMENT.staffAppId ? "mem-enjoye-owner" : "mem-actor",
      user_id: actorStaffId,
      auth_user_id: AUTH_UUID,
      organization_id: FUTURE_QA_APPOINTMENT.organizationAppId,
      role,
      is_active: true,
      display_name:
        actorStaffId === FUTURE_QA_APPOINTMENT.staffAppId
          ? FUTURE_QA_APPOINTMENT.staffName
          : "櫃台小瑜",
    },
  ];
  if (actorStaffId !== FUTURE_QA_APPOINTMENT.staffAppId) {
    memberships.push({
      id: "mem-assigned",
      user_id: FUTURE_QA_APPOINTMENT.staffAppId,
      auth_user_id: null,
      organization_id: FUTURE_QA_APPOINTMENT.organizationAppId,
      role: "STAFF",
      is_active: true,
      display_name: FUTURE_QA_APPOINTMENT.staffName,
    });
  }
  return {
    staff_auth_memberships: memberships,
    organizations: [
      {
        id: FUTURE_QA_APPOINTMENT.organizationDbId,
        app_id: FUTURE_QA_APPOINTMENT.organizationAppId,
      },
    ],
    locations: [
      {
        id: FUTURE_QA_APPOINTMENT.locationDbId,
        app_id: FUTURE_QA_APPOINTMENT.locationAppId,
        organization_id: FUTURE_QA_APPOINTMENT.organizationDbId,
      },
    ],
    customers: [
      {
        id: FUTURE_QA_APPOINTMENT.customerDbId,
        app_id: FUTURE_QA_APPOINTMENT.customerAppId,
        organization_id: FUTURE_QA_APPOINTMENT.organizationDbId,
        full_name: FUTURE_QA_APPOINTMENT.customerName,
      },
    ],
    services: [
      {
        id: FUTURE_QA_APPOINTMENT.serviceDbId,
        app_id: FUTURE_QA_APPOINTMENT.serviceAppId,
        organization_id: FUTURE_QA_APPOINTMENT.organizationDbId,
        name: FUTURE_QA_APPOINTMENT.serviceName,
      },
    ],
    appointments: [],
  };
}

function writeClient(
  role = "OWNER",
  actorStaffId: string = FUTURE_QA_APPOINTMENT.staffAppId,
): AppointmentWriteClient {
  const tables = validTables(role, actorStaffId);
  return {
    auth: {
      async getUser() {
        return { data: { user: { id: AUTH_UUID } }, error: null };
      },
    },
    from(table: string) {
      return {
        select() {
          return new FakeQuery(tables[table] ?? []);
        },
        insert(payload: Record<string, unknown>) {
          return new FakeQuery(tables[table] ?? [], [], payload, (row) => {
            tables[table] = [...(tables[table] ?? []), row];
          });
        },
      };
    },
  };
}

const WRITE_ON = {
  [APPOINTMENT_REMOTE_WRITE_PILOT_ENV]: "1",
  [CALENDAR_REMOTE_READ_PILOT_ENV]: "1",
};

describe("Phase 1C-6B.1 appointment remote write foundation", () => {
  beforeEach(() => {
    resetAppointmentRemoteWriteRevisionForTests();
  });

  it("does not require global persistence and stays off in production", () => {
    expect(getPersistenceDriver({})).toBe("local");
    expect(isAppointmentRemoteWritePilotEnabled({})).toBe(false);
    expect(isAppointmentRemoteWritePilotEnabled(WRITE_ON)).toBe(true);
    expect(
      isAppointmentRemoteWritePilotEnabled({
        ...WRITE_ON,
        VERCEL_ENV: "production",
      }),
    ).toBe(true);
    expect(
      isAppointmentRemoteWritePilotEnabled({
        ...WRITE_ON,
        VERCEL_TARGET_ENV: "production",
      }),
    ).toBe(true);
    expect(
      isAppointmentRemoteWritePilotEnabled({
        [APPOINTMENT_REMOTE_WRITE_PILOT_ENV]: "1",
        BEAUTY_OS_PERSISTENCE: "supabase",
        BEAUTY_OS_PERSISTENCE_ALLOW_REMOTE: "1",
      }),
    ).toBe(false);
    expect(
      getPersistenceDriver({
        [APPOINTMENT_REMOTE_WRITE_PILOT_ENV]: "1",
        [CALENDAR_REMOTE_READ_PILOT_ENV]: "1",
      }),
    ).toBe("local");
  });

  it("Owner guard remains OWNER-only; Cancel uses the operational capability", () => {
    expect(() => assertAppointmentWritePilotOwner("OWNER")).not.toThrow();
    for (const role of ["MANAGER", "STAFF", "RECEPTIONIST", "ACCOUNTANT"]) {
      expect(() => assertAppointmentWritePilotOwner(role)).toThrow(AppointmentWritePilotDeniedError);
    }
    for (const role of ["OWNER", "MANAGER", "STAFF", "RECEPTIONIST"]) {
      expect(() => assertAppointmentWriteCancelRole(role)).not.toThrow();
    }
    expect(() => assertAppointmentWriteCancelRole("ACCOUNTANT")).toThrow(
      AppointmentWritePilotDeniedError,
    );
  });

  it("create-only boundary refuses update/reschedule/cancel/status/delete", async () => {
    const persistence = await createAuthenticatedAppointmentWritePersistence(writeClient());
    expect(() => persistence.update()).toThrow(AppointmentWriteCreateOnlyError);
    expect(() => persistence.reschedule()).toThrow(AppointmentWriteCreateOnlyError);
    expect(() => persistence.cancel()).toThrow(AppointmentWriteCreateOnlyError);
    expect(() => persistence.changeStatus()).toThrow(AppointmentWriteCreateOnlyError);
    expect(() => persistence.delete()).toThrow(AppointmentWriteCreateOnlyError);
    expect(() => refuseAppointmentWriteMutation("update")).toThrow(/create-only/);
  });

  it("prepares BOOKED create with canonical snapshots and mapped identities", async () => {
    const persistence = await createAuthenticatedAppointmentWritePersistence(writeClient());
    const prepared = persistence.prepare({
      organizationId: FUTURE_QA_APPOINTMENT.organizationAppId,
      locationId: FUTURE_QA_APPOINTMENT.locationAppId,
      customerId: FUTURE_QA_APPOINTMENT.customerAppId,
      serviceId: FUTURE_QA_APPOINTMENT.serviceAppId,
      staffId: FUTURE_QA_APPOINTMENT.staffAppId,
      appointmentId: "apt-prep01-abcdef",
      dateYmd: "2026-10-16",
      startHm: "10:00",
      durationMinutes: 100,
      customerName: "UI Fake Customer",
      serviceName: "UI Fake Service",
      staffName: "UI Fake Staff",
      status: "CANCELLED",
    });
    expect(prepared.status).toBe("BOOKED");
    expect(prepared.customerName).toBe(FUTURE_QA_APPOINTMENT.customerName);
    expect(prepared.serviceName).toBe(FUTURE_QA_APPOINTMENT.serviceName);
    expect(prepared.staffName).toBe(FUTURE_QA_APPOINTMENT.staffName);
    expect(prepared.staffId).toBe(FUTURE_QA_APPOINTMENT.staffAppId);
    expect(prepared.createdBy).toBe(FUTURE_QA_APPOINTMENT.staffAppId);
    expect(prepared.startAt).toBe("2026-10-16T02:00:00.000Z");
    expect(prepared.endAt).toBe("2026-10-16T03:40:00.000Z");
    const created = await persistence.create(prepared);
    expect(created.appointment.id).toBe("apt-prep01-abcdef");
    expect(created.appointment.status).toBe("BOOKED");
    expect(created.appointment.id).not.toBe(
      (created.appointment as { dbId?: string }).dbId ?? created.appointment.createdAt,
    );
  });

  it("lets operational salon roles create and keeps ACCOUNTANT denied", async () => {
    for (const role of ["OWNER", "MANAGER", "STAFF", "RECEPTIONIST"] as const) {
      const created = await runAuthenticatedAppointmentWriteCreate(
        writeClient(role),
        {
          organizationId: FUTURE_QA_APPOINTMENT.organizationAppId,
          locationId: FUTURE_QA_APPOINTMENT.locationAppId,
          customerId: FUTURE_QA_APPOINTMENT.customerAppId,
          serviceId: FUTURE_QA_APPOINTMENT.serviceAppId,
          staffId: FUTURE_QA_APPOINTMENT.staffAppId,
          dateYmd: "2026-10-16",
          startHm: "15:00",
          durationMinutes: 60,
        },
        WRITE_ON,
        BOOKING_DAY_OK,
      );
      expect(created.appointment.staffId).toBe(FUTURE_QA_APPOINTMENT.staffAppId);
      expect(created.appointment.createdBy).toBe(FUTURE_QA_APPOINTMENT.staffAppId);
    }
    await expect(
      runAuthenticatedAppointmentWriteCreate(
        writeClient("ACCOUNTANT"),
        {
          organizationId: FUTURE_QA_APPOINTMENT.organizationAppId,
          locationId: FUTURE_QA_APPOINTMENT.locationAppId,
          customerId: FUTURE_QA_APPOINTMENT.customerAppId,
          serviceId: FUTURE_QA_APPOINTMENT.serviceAppId,
          staffId: FUTURE_QA_APPOINTMENT.staffAppId,
          dateYmd: "2026-10-16",
          startHm: "16:00",
          durationMinutes: 60,
        },
        WRITE_ON,
      ),
    ).rejects.toBeInstanceOf(AppointmentWritePilotDeniedError);
  });

  it("keeps created_by on the logged-in actor when assigned staff differs", async () => {
    const created = await runAuthenticatedAppointmentWriteCreate(
      writeClient("RECEPTIONIST", "staff-020"),
      {
        organizationId: FUTURE_QA_APPOINTMENT.organizationAppId,
        locationId: FUTURE_QA_APPOINTMENT.locationAppId,
        customerId: FUTURE_QA_APPOINTMENT.customerAppId,
        serviceId: FUTURE_QA_APPOINTMENT.serviceAppId,
        staffId: FUTURE_QA_APPOINTMENT.staffAppId,
        dateYmd: "2026-10-16",
        startHm: "17:00",
        durationMinutes: 60,
      },
      WRITE_ON,
      BOOKING_DAY_OK,
    );
    expect(created.appointment.staffId).toBe(FUTURE_QA_APPOINTMENT.staffAppId);
    expect(created.appointment.createdBy).toBe("staff-020");
    expect(created.appointment.staffId).not.toBe(created.appointment.createdBy);
    expect(created.appointment.staffId).not.toBe(AUTH_UUID);
    expect(created.appointment.createdBy).not.toBe(AUTH_UUID);
  });

  it("run path stays off unless the write flag is on", async () => {
    await expect(
      runAuthenticatedAppointmentWriteCreate(writeClient(), {
        organizationId: FUTURE_QA_APPOINTMENT.organizationAppId,
        locationId: FUTURE_QA_APPOINTMENT.locationAppId,
        customerId: FUTURE_QA_APPOINTMENT.customerAppId,
        serviceId: FUTURE_QA_APPOINTMENT.serviceAppId,
        staffId: FUTURE_QA_APPOINTMENT.staffAppId,
        dateYmd: "2026-10-16",
        startHm: "14:00",
        durationMinutes: 60,
      }),
    ).rejects.toThrow(/pilot is off/);
  });

  it("emits a refresh revision for Calendar / 360 / Today request keys", () => {
    expect(getAppointmentRemoteWriteRevision()).toBe(0);
    emitAppointmentRemoteWriteRefresh({
      organizationId: FUTURE_QA_APPOINTMENT.organizationAppId,
      customerId: FUTURE_QA_APPOINTMENT.customerAppId,
      locationId: FUTURE_QA_APPOINTMENT.locationAppId,
      startAt: "2026-10-09T02:00:00.000Z",
    });
    expect(getAppointmentRemoteWriteRevision()).toBe(1);
    const calendar = readFileSync(
      path.join(process.cwd(), "features/calendar/use-calendar-remote-read.ts"),
      "utf8",
    );
    const tab = readFileSync(
      path.join(process.cwd(), "features/customers/use-appointment-remote-read.ts"),
      "utf8",
    );
    const today = readFileSync(
      path.join(process.cwd(), "features/today/use-today-remote-read.ts"),
      "utf8",
    );
    expect(calendar).toMatch(/useAppointmentRemoteWriteRevision/);
    expect(tab).toMatch(/useAppointmentRemoteWriteRevision/);
    expect(today).toMatch(/useAppointmentRemoteWriteRevision/);
  });

  it("keeps the write graph out of Calendar RSC and live mutation surfaces", () => {
    const page = readFileSync(
      path.join(process.cwd(), "app/staff/(app)/calendar/page.tsx"),
      "utf8",
    );
    const calendar = readFileSync(
      path.join(process.cwd(), "features/calendar/CalendarPage.tsx"),
      "utf8",
    );
    const flag = readFileSync(
      path.join(process.cwd(), "lib/appointments/appointment-remote-write-flag.ts"),
      "utf8",
    );
    const factory = readFileSync(
      path.join(process.cwd(), "lib/appointments/appointment-remote-write-pilot.ts"),
      "utf8",
    );
    const create = readFileSync(
      path.join(process.cwd(), "lib/appointments/appointment-write-create.ts"),
      "utf8",
    );
    expect(page).toMatch(/calendar-remote-read-flag|appointment-remote-write-flag/);
    expect(page).not.toMatch(/appointment-remote-write-pilot|AuthenticatedAppointmentTableStore|AppointmentRemoteAdapter/);
    expect(calendar).not.toMatch(
      /createAuthenticatedAppointmentWritePersistence|AuthenticatedAppointmentTableStore|AppointmentRemoteAdapter/,
    );
    expect(calendar).toMatch(/createAppointment/);
    expect(calendar).toMatch(/use-calendar-remote-write|submitCalendarRemoteAppointmentCreate/);
    expect(flag).not.toMatch(
      /AppointmentRemoteAdapter|AuthenticatedAppointmentTableStore|loadAuthenticatedIdentityCatalog|createServiceRoleClient/,
    );
    expect(factory).not.toMatch(/createServiceRoleClient|SUPABASE_SERVICE_ROLE_KEY/);
    expect(factory).not.toMatch(/createRemoteOperationalPersistence/);
    expect(factory).toMatch(/Does not enable BEAUTY_OS_PERSISTENCE/);
    expect(create).not.toMatch(/from\(["']@\/lib\/appointments\/store["']\)|createAppointment\(/);
    expect(create).not.toMatch(/\.upsert\(/);
    expect(existsSync(path.join(process.cwd(), "app/staff/appointment-bootstrap/page.tsx"))).toBe(
      false,
    );
    for (const file of [
      "features/treatments/TreatmentWorkspace.tsx",
      "features/checkout/CheckoutPageClient.tsx",
    ]) {
      const source = readFileSync(path.join(process.cwd(), file), "utf8");
      expect(source).not.toMatch(
        /createAuthenticatedAppointmentWritePersistence|runAuthenticatedAppointmentWriteCreate|BEAUTY_OS_APPOINTMENT_REMOTE_WRITE_PILOT/,
      );
    }
  });
});
