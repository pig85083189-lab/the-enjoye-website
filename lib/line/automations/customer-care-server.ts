/**
 * Server-only sender for the four customer-care LINE automations
 * (birthday / holiday / satisfaction / coupon expiry).
 *
 * Fail-closed layers, same pattern as the appointment reminder:
 * 1. env gate BEAUTY_OS_LINE_AUTOMATIONS_PUSH_OPEN=1 + _ORG matching
 *    this organization (default closed; Preview sends nothing);
 * 2. the store's own line_automation_rules switch per automation;
 * 3. only verified, active LINE-bound customers of this organization;
 * 4. LINE quota check (unknown quota blocks);
 * 5. outbox claim in line_automation_deliveries with a unique dedupe
 *    key, so cron re-scans and concurrent runs never double-send.
 * Until the Booking SQL (supabase/line_automations_customer_care
 * .review.sql) runs, enqueue fails and nothing is sent.
 *
 * Coupon expiry reads Finance ticket_definitions.expires_on; tickets
 * without an expiry date are never reminded (no invented dates).
 * Holiday dates come from line_holiday_dates; a missing date row
 * means no holiday send that year. Satisfaction replies are not
 * collected yet (待確認) — the message asks for a direct reply.
 */
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { decryptLineCredential } from "@/lib/line/line-crypto";
import { isLineUserId } from "@/lib/line/line-bind";
import { executeLinePushMessagesHttp } from "@/lib/line/line-push-adapter";
import { fetchLineMessageQuota } from "@/lib/line/line-quota-adapter";
import {
  lineOfficialQuotaBlockMessage,
  lineQuotaBlocksSend,
} from "@/lib/line/line-quota";
import { parseLineAutomationTimingConfig } from "@/lib/line/automations/rules";
import {
  addDaysYmd,
  canRetryCustomerCareDelivery,
  couponAdvanceDays,
  customerCareDedupeKey,
  customerCareRequestId,
  dueBirthdayOccurrence,
  dueHoliday,
  isCouponDue,
  isCustomerCareAutomationId,
  isCustomerCarePushOpen,
  isSatisfactionDue,
  renderCustomerCareTemplate,
  taipeiYmd,
  CUSTOMER_CARE_AUTOMATION_IDS,
  type CustomerCareAutomationId,
  type HolidayDateRow,
} from "@/lib/line/automations/customer-care";
import { resolveFinanceTicketMemberKeys } from "@/lib/line/automations/appointment-reminder-balances-server";

type Db = NonNullable<ReturnType<typeof createServiceRoleClient>>;
type Row = Record<string, unknown>;

const MAX_ATTEMPTS_PER_RUN = 100;
const MAX_BOUND_CUSTOMERS = 500;

type Rule = {
  automationType: CustomerCareAutomationId;
  selectedTimingIds: string[];
  template: string;
};

type BoundCustomer = {
  id: string;
  appId: string;
  name: string;
  birthday: string | null;
  bindingId: string;
};

type DueDelivery = {
  automationType: CustomerCareAutomationId;
  timingId: string;
  eventKey: string;
  customer: BoundCustomer;
  holidayLabel?: string | null;
  couponExpiresOn?: string | null;
};

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

async function loadOrganization(
  client: Db,
  organizationId: string,
): Promise<{ uuid: string; name: string } | null> {
  const withName = await client
    .from("organizations")
    .select("id,name")
    .eq("app_id", organizationId)
    .maybeSingle();
  if (!withName.error && withName.data) {
    const row = withName.data as Row;
    return { uuid: str(row.id), name: str(row.name) };
  }
  // Name column may not exist on every deployment; store name then
  // renders as a dropped template line, never a fabricated name.
  const plain = await client
    .from("organizations")
    .select("id")
    .eq("app_id", organizationId)
    .maybeSingle();
  if (plain.error || !plain.data) return null;
  return { uuid: str((plain.data as Row).id), name: "" };
}

async function loadRules(
  client: Db,
  organizationId: string,
): Promise<Rule[] | null> {
  const read = await client
    .from("line_automation_rules")
    .select("automation_type,enabled,timing_config,message_template")
    .eq("organization_id", organizationId)
    .in("automation_type", [...CUSTOMER_CARE_AUTOMATION_IDS]);
  if (read.error) return null;
  const rules: Rule[] = [];
  for (const raw of (read.data ?? []) as Row[]) {
    const type = str(raw.automation_type);
    if (!isCustomerCareAutomationId(type)) continue;
    if (raw.enabled !== true) continue;
    const timing = parseLineAutomationTimingConfig(raw.timing_config);
    const selectedTimingIds = timing?.selectedTimingIds ?? [];
    if (!selectedTimingIds.length) continue;
    rules.push({
      automationType: type,
      selectedTimingIds,
      template: str(raw.message_template),
    });
  }
  return rules;
}

/** Verified active bindings joined to this org's customers. */
async function loadBoundCustomers(
  client: Db,
  organizationId: string,
  orgUuid: string,
): Promise<BoundCustomer[] | null> {
  const bindings = await client
    .from("line_customer_bindings")
    .select("id,customer_id,customer_uuid")
    .eq("organization_id", organizationId)
    .eq("verified", true)
    .eq("status", "active")
    .not("confirmed_at", "is", null)
    .limit(MAX_BOUND_CUSTOMERS);
  if (bindings.error) return null;
  const bindingRows = (bindings.data ?? []) as Row[];
  if (!bindingRows.length) return [];

  const keys = [
    ...new Set(
      bindingRows.flatMap((row) =>
        [str(row.customer_id), str(row.customer_uuid)].filter(Boolean),
      ),
    ),
  ];
  const [byId, byAppId] = await Promise.all([
    client
      .from("customers")
      .select("id,app_id,full_name,birthday,status")
      .eq("organization_id", orgUuid)
      .in("id", keys)
      .limit(MAX_BOUND_CUSTOMERS),
    client
      .from("customers")
      .select("id,app_id,full_name,birthday,status")
      .eq("organization_id", orgUuid)
      .in("app_id", keys)
      .limit(MAX_BOUND_CUSTOMERS),
  ]);
  if (byId.error && byAppId.error) return null;
  const customerByKey = new Map<string, Row>();
  for (const row of [
    ...((byId.data ?? []) as Row[]),
    ...((byAppId.data ?? []) as Row[]),
  ]) {
    if (str(row.id)) customerByKey.set(str(row.id), row);
    if (str(row.app_id)) customerByKey.set(str(row.app_id), row);
  }

  const bound: BoundCustomer[] = [];
  const seen = new Set<string>();
  for (const binding of bindingRows) {
    const customer =
      customerByKey.get(str(binding.customer_uuid)) ??
      customerByKey.get(str(binding.customer_id));
    if (!customer) continue;
    const status = str(customer.status).toUpperCase();
    if (status === "INACTIVE" || status === "ARCHIVED") continue;
    const id = str(customer.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    bound.push({
      id,
      appId: str(customer.app_id),
      name: str(customer.full_name),
      birthday: str(customer.birthday).slice(0, 10) || null,
      bindingId: str(binding.id),
    });
  }
  return bound;
}

async function collectDue(input: {
  client: Db;
  organizationId: string;
  orgUuid: string;
  rules: Rule[];
  bound: BoundCustomer[];
  now: Date;
}): Promise<{ due: DueDelivery[]; skipped: string[] }> {
  const { client, organizationId, orgUuid, rules, bound, now } = input;
  const due: DueDelivery[] = [];
  const skipped: string[] = [];
  const ruleByType = new Map(rules.map((rule) => [rule.automationType, rule]));

  const birthdayRule = ruleByType.get("birthday_greeting");
  if (birthdayRule) {
    for (const customer of bound) {
      for (const timingId of birthdayRule.selectedTimingIds) {
        const occurrence = dueBirthdayOccurrence({
          birthdayYmd: customer.birthday,
          timingId,
          now,
        });
        if (!occurrence) continue;
        due.push({
          automationType: "birthday_greeting",
          timingId,
          eventKey: occurrence,
          customer,
        });
      }
    }
  }

  const holidayRule = ruleByType.get("holiday_greeting");
  if (holidayRule) {
    if (!/^[A-Za-z0-9-]+$/.test(organizationId)) {
      skipped.push("holiday_greeting:invalid_org");
    } else {
      const today = taipeiYmd(now);
      const read = await client
        .from("line_holiday_dates")
        .select("organization_id,holiday_id,occurs_on,label")
        .eq("occurs_on", today)
        .or(`organization_id.eq.${organizationId},organization_id.is.null`)
        .limit(20);
      if (read.error) {
        // Date table not created yet (SQL not run): fail closed.
        skipped.push("holiday_greeting:holiday_dates_unavailable");
      } else {
        const rows: HolidayDateRow[] = ((read.data ?? []) as Row[]).map(
          (row) => ({
            organizationId: str(row.organization_id) || null,
            holidayId: str(row.holiday_id),
            occursOn: str(row.occurs_on).slice(0, 10),
            label: str(row.label) || null,
          }),
        );
        const holiday = dueHoliday({
          rows,
          organizationId,
          selectedTimingIds: holidayRule.selectedTimingIds,
          now,
        });
        if (!holiday) {
          skipped.push("holiday_greeting:no_holiday_date_today");
        } else {
          for (const customer of bound) {
            due.push({
              automationType: "holiday_greeting",
              timingId: holiday.holidayId,
              eventKey: holiday.occursOn,
              customer,
              holidayLabel: holiday.label,
            });
          }
        }
      }
    }
  }

  const satisfactionRule = ruleByType.get("satisfaction_survey");
  if (satisfactionRule && bound.length) {
    const since = new Date(now.getTime() - 48 * 60 * 60_000).toISOString();
    const read = await client
      .from("treatments")
      .select("id,customer_id,completed_at,status")
      .eq("organization_id", orgUuid)
      .eq("status", "COMPLETED")
      .gte("completed_at", since)
      .order("completed_at", { ascending: true })
      .limit(200);
    if (read.error) {
      skipped.push("satisfaction_survey:treatments_unavailable");
    } else {
      const boundById = new Map(bound.map((c) => [c.id, c]));
      const boundByAppId = new Map(
        bound.filter((c) => c.appId).map((c) => [c.appId, c]),
      );
      for (const row of (read.data ?? []) as Row[]) {
        const customer =
          boundById.get(str(row.customer_id)) ??
          boundByAppId.get(str(row.customer_id));
        if (!customer || !str(row.id)) continue;
        for (const timingId of satisfactionRule.selectedTimingIds) {
          if (
            !isSatisfactionDue({
              completedAt: str(row.completed_at),
              timingId,
              now,
            })
          ) {
            continue;
          }
          due.push({
            automationType: "satisfaction_survey",
            timingId,
            eventKey: str(row.id),
            customer,
          });
        }
      }
    }
  }

  const couponRule = ruleByType.get("coupon_expiry");
  if (couponRule && bound.length) {
    const today = taipeiYmd(now);
    const targetDates = [
      ...new Set(
        couponRule.selectedTimingIds.flatMap((timingId) => {
          const days = couponAdvanceDays(timingId);
          return days == null ? [] : [addDaysYmd(today, days)];
        }),
      ),
    ];
    const finance = createBeautyOsFinanceClient();
    if (!finance || !targetDates.length) {
      skipped.push("coupon_expiry:finance_unavailable");
    } else {
      // Resolve each bound customer's exact Finance ticket keys;
      // unresolved identity = that customer is not reminded.
      const customerByMemberKey = new Map<string, BoundCustomer>();
      let financeOrgUuid = "";
      let identityFailed = false;
      for (const customer of bound) {
        const resolved = await resolveFinanceTicketMemberKeys({
          organizationId,
          bookingCustomerId: customer.id,
          bookingCustomerAppId: customer.appId,
          db: finance,
        });
        if (!resolved) continue;
        if (financeOrgUuid && financeOrgUuid !== resolved.organizationDbId) {
          identityFailed = true;
          break;
        }
        financeOrgUuid = resolved.organizationDbId;
        for (const key of resolved.memberKeys) {
          if (!customerByMemberKey.has(key)) {
            customerByMemberKey.set(key, customer);
          }
        }
      }
      if (identityFailed || !financeOrgUuid || !customerByMemberKey.size) {
        skipped.push("coupon_expiry:identity_unresolved");
      } else {
        const definitions = await finance
          .from("ticket_definitions")
          .select("id,expires_on")
          .eq("organization_id", financeOrgUuid)
          .in("expires_on", targetDates)
          .limit(200);
        const definitionRows = definitions.error
          ? []
          : ((definitions.data ?? []) as Row[]);
        if (definitions.error) {
          skipped.push("coupon_expiry:definitions_unavailable");
        } else if (definitionRows.length) {
          const expiresByDefinition = new Map(
            definitionRows.map((row) => [
              str(row.id),
              str(row.expires_on).slice(0, 10),
            ]),
          );
          const wallet = await finance
            .from("ticket_wallet_entries")
            .select("id,member_key,ticket_definition_id,status,remaining_uses,remaining_balance")
            .eq("organization_id", financeOrgUuid)
            .eq("status", "available")
            .in("ticket_definition_id", [...expiresByDefinition.keys()])
            .in("member_key", [...customerByMemberKey.keys()])
            .limit(500);
          if (wallet.error) {
            skipped.push("coupon_expiry:wallet_unavailable");
          } else {
            for (const row of (wallet.data ?? []) as Row[]) {
              const customer = customerByMemberKey.get(str(row.member_key));
              const expiresOn = expiresByDefinition.get(
                str(row.ticket_definition_id),
              );
              if (!customer || !expiresOn || !str(row.id)) continue;
              const uses =
                typeof row.remaining_uses === "number"
                  ? row.remaining_uses
                  : null;
              if (uses === 0) continue;
              const balance =
                typeof row.remaining_balance === "number"
                  ? row.remaining_balance
                  : null;
              if (balance === 0 && uses == null) continue;
              for (const timingId of couponRule.selectedTimingIds) {
                if (!isCouponDue({ expiresOn, timingId, now })) continue;
                due.push({
                  automationType: "coupon_expiry",
                  timingId,
                  eventKey: `${str(row.id)}:${expiresOn}`,
                  customer,
                  couponExpiresOn: expiresOn,
                });
              }
            }
          }
        }
      }
    }
  }

  return { due, skipped };
}

type Enqueued = {
  id: string;
  status: string;
  due: DueDelivery;
  dedupeKey: string;
};

async function enqueueDue(
  client: Db,
  organizationId: string,
  due: DueDelivery,
  messageText: string,
): Promise<Enqueued | null> {
  const dedupeKey = customerCareDedupeKey({
    automationType: due.automationType,
    customerId: due.customer.id,
    timingId: due.timingId,
    eventKey: due.eventKey,
  });
  const inserted = await client
    .from("line_automation_deliveries")
    .insert({
      organization_id: organizationId,
      automation_type: due.automationType,
      timing_id: due.timingId,
      dedupe_key: dedupeKey,
      customer_id: due.customer.id,
      message_text: messageText,
      request_id: customerCareRequestId(dedupeKey),
      status: "QUEUED",
    })
    .select("id,status")
    .maybeSingle();
  if (!inserted.error && inserted.data) {
    const row = inserted.data as Row;
    return { id: str(row.id), status: str(row.status), due, dedupeKey };
  }
  // Conflict (already enqueued by an earlier/concurrent run) or the
  // outbox table does not exist yet (SQL not run): read back; a
  // missing table yields no row and the caller fails closed.
  const existing = await client
    .from("line_automation_deliveries")
    .select("id,status")
    .eq("organization_id", organizationId)
    .eq("automation_type", due.automationType)
    .eq("dedupe_key", dedupeKey)
    .maybeSingle();
  if (existing.error || !existing.data) return null;
  const row = existing.data as Row;
  return { id: str(row.id), status: str(row.status), due, dedupeKey };
}

/**
 * Cron sender (every minute). Gate closed or every rule disabled =
 * no scan, no writes, no send.
 */
export async function runCustomerCareAutomations(
  organizationId: string,
  now: Date = new Date(),
) {
  if (!isCustomerCarePushOpen(organizationId)) {
    return {
      ok: true as const,
      status: "disabled" as const,
      attempted: 0,
      accepted: 0,
      failed: 0,
      skipped: [] as string[],
    };
  }
  const client = createServiceRoleClient();
  if (!client) {
    return {
      ok: false as const,
      status: "config_missing" as const,
      attempted: 0,
      accepted: 0,
      failed: 0,
      skipped: [] as string[],
    };
  }
  const rules = await loadRules(client, organizationId);
  if (!rules) {
    return {
      ok: false as const,
      status: "query_failed" as const,
      attempted: 0,
      accepted: 0,
      failed: 0,
      skipped: [] as string[],
    };
  }
  if (!rules.length) {
    return {
      ok: true as const,
      status: "rule_disabled" as const,
      attempted: 0,
      accepted: 0,
      failed: 0,
      skipped: [] as string[],
    };
  }
  const org = await loadOrganization(client, organizationId);
  if (!org?.uuid) {
    return {
      ok: false as const,
      status: "org_missing" as const,
      attempted: 0,
      accepted: 0,
      failed: 0,
      skipped: [] as string[],
    };
  }
  const bound = await loadBoundCustomers(client, organizationId, org.uuid);
  if (!bound) {
    return {
      ok: false as const,
      status: "query_failed" as const,
      attempted: 0,
      accepted: 0,
      failed: 0,
      skipped: [] as string[],
    };
  }

  const { due, skipped } = await collectDue({
    client,
    organizationId,
    orgUuid: org.uuid,
    rules,
    bound,
    now,
  });
  const ruleByType = new Map(rules.map((rule) => [rule.automationType, rule]));

  // Enqueue first (outbox is the anti-duplicate authority), then
  // attempt only rows that are new or retryable.
  const attemptable: Enqueued[] = [];
  let outboxUnavailable = false;
  for (const item of due.slice(0, MAX_ATTEMPTS_PER_RUN)) {
    const rule = ruleByType.get(item.automationType)!;
    const rendered = renderCustomerCareTemplate({
      automationType: item.automationType,
      template: rule.template,
      customerName: item.customer.name,
      storeName: org.name,
      holidayLabel: item.holidayLabel,
      couponExpiresOn: item.couponExpiresOn,
    });
    const enqueued = await enqueueDue(
      client,
      organizationId,
      item,
      rendered.ok ? rendered.text : "",
    );
    if (!enqueued) {
      outboxUnavailable = true;
      continue;
    }
    if (canRetryCustomerCareDelivery(enqueued.status)) {
      attemptable.push(enqueued);
    }
  }
  if (outboxUnavailable) skipped.push("outbox_unavailable_sql_not_run");
  if (!attemptable.length) {
    return {
      ok: true as const,
      status: "done" as const,
      attempted: 0,
      accepted: 0,
      failed: 0,
      skipped,
    };
  }

  // Official-account token + quota, checked once per run.
  const secret = await client
    .from("line_official_account_secrets")
    .select("channel_access_token_cipher")
    .eq("organization_id", organizationId)
    .maybeSingle();
  const tokenCipher = str(
    (secret.data as Row | null)?.channel_access_token_cipher,
  );
  const token = tokenCipher.startsWith("v1.")
    ? decryptLineCredential(tokenCipher)
    : null;

  const finish = async (
    enqueued: Enqueued,
    status: string,
    message: string,
    extra: Record<string, unknown> = {},
  ) => {
    const current = await client
      .from("line_automation_deliveries")
      .select("attempts")
      .eq("id", enqueued.id)
      .maybeSingle();
    const attempts =
      typeof (current.data as Row | null)?.attempts === "number"
        ? ((current.data as Row).attempts as number)
        : 0;
    await client
      .from("line_automation_deliveries")
      .update({
        status,
        last_error: status === "ACCEPTED" ? null : message,
        attempts: attempts + 1,
        updated_at: new Date().toISOString(),
        ...(status === "ACCEPTED"
          ? { sent_at: new Date().toISOString() }
          : {}),
        ...extra,
      })
      .eq("id", enqueued.id)
      .neq("status", "ACCEPTED");
    return status;
  };

  if (!token?.ok) {
    let failed = 0;
    for (const enqueued of attemptable) {
      await finish(
        enqueued,
        "FAILED",
        "找不到或無法解密官方 LINE 憑證，尚未發送",
      );
      failed += 1;
    }
    return {
      ok: false as const,
      status: "credential_missing" as const,
      attempted: attemptable.length,
      accepted: 0,
      failed,
      skipped,
    };
  }

  const quota = await fetchLineMessageQuota({ accessToken: token.plaintext });
  if (lineQuotaBlocksSend(quota)) {
    // Recorded honestly and retryable on a later run within grace.
    for (const enqueued of attemptable) {
      await finish(enqueued, "SEND_CLOSED", lineOfficialQuotaBlockMessage(quota));
    }
    return {
      ok: true as const,
      status: "quota_blocked" as const,
      attempted: attemptable.length,
      accepted: 0,
      failed: 0,
      skipped,
    };
  }

  let accepted = 0;
  let failed = 0;
  for (const enqueued of attemptable) {
    const { due: item } = enqueued;
    const rule = ruleByType.get(item.automationType)!;
    const rendered = renderCustomerCareTemplate({
      automationType: item.automationType,
      template: rule.template,
      customerName: item.customer.name,
      storeName: org.name,
      holidayLabel: item.holidayLabel,
      couponExpiresOn: item.couponExpiresOn,
    });
    if (!rendered.ok) {
      await finish(
        enqueued,
        "FAILED",
        rendered.reason === "unknown_token"
          ? "範本有未知變數，尚未發送（請修正範本）"
          : "範本渲染後為空，尚未發送",
      );
      failed += 1;
      continue;
    }
    const bindingSecret = await client
      .from("line_customer_binding_secrets")
      .select("line_user_id_cipher")
      .eq("binding_id", item.customer.bindingId)
      .maybeSingle();
    const recipientCipher = str(
      (bindingSecret.data as Row | null)?.line_user_id_cipher,
    );
    const userId = recipientCipher.startsWith("v1.")
      ? decryptLineCredential(recipientCipher)
      : null;
    if (!userId?.ok || !isLineUserId(userId.plaintext)) {
      await finish(enqueued, "UNBOUND", "客人 LINE 綁定無法讀取，尚未發送");
      failed += 1;
      continue;
    }
    // Claim: only one concurrent run may move the row to SENDING.
    const claimed = await client
      .from("line_automation_deliveries")
      .update({
        status: "SENDING",
        claimed_at: new Date().toISOString(),
        message_text: rendered.text,
      })
      .eq("id", enqueued.id)
      .eq("status", enqueued.status)
      .select("id");
    if (claimed.error || !claimed.data?.length) continue;
    const result = await executeLinePushMessagesHttp({
      accessToken: token.plaintext,
      lineUserId: userId.plaintext,
      messages: [{ type: "text", text: rendered.text }],
      requestId: customerCareRequestId(enqueued.dedupeKey),
      pushOpen: true, // env gate + rule switch already checked above
    });
    if (result.httpOk) {
      await finish(enqueued, "ACCEPTED", "LINE 已接受推播", {
        line_request_id: result.lineRequestId,
        http_status: result.httpStatus,
      });
      accepted += 1;
    } else {
      await finish(
        enqueued,
        "FAILED",
        result.timedOut
          ? "LINE 推播逾時，結果未確認；可用同一紀錄重試（Retry-Key 相同）"
          : `LINE 推播失敗（HTTP ${result.httpStatus ?? "—"}），可重試`,
        {
          line_request_id: result.lineRequestId,
          http_status: result.httpStatus,
        },
      );
      failed += 1;
    }
  }

  return {
    ok: true as const,
    status: "done" as const,
    attempted: attemptable.length,
    accepted,
    failed,
    skipped,
  };
}
