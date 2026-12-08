import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

export async function withFinancePackageFixture(run) {
  const { Client } = (await import(process.env.TEST_PG_DRIVER || "pg")).default;
  async function connect(database) {
    const c = new Client({ host: "127.0.0.1", port: 55432, user: "postgres", database });
    await c.connect();
    return c;
  }
  const admin = await connect("postgres");
  const prefix = "bag_package_" + randomUUID().replaceAll("-", "");
  const financeName = prefix + "_finance";
  const bookingName = prefix + "_booking";
  let finance, second, booking;
  try {
    await admin.query(`
      do $$ begin
        if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
        if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
        if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
      end $$;
    `);
    await admin.query(`create database ${financeName}`);
    await admin.query(`create database ${bookingName}`);
    [finance, second, booking] = await Promise.all(
      [financeName, financeName, bookingName].map(connect)
    );
    const financeOrg = "62bd49b6-a4c3-4da1-b53e-4746923685f1";
    const bookingOrg = "f59c48df-68d1-4718-822c-f03e21aa5d9d";
    const activity = "1f394965-143c-4c0d-a24c-74ba09ecd90b";
    const [member, bookingMember, location, bookingLocation, actor, award, prize, release, draft, course1, course2] =
      Array.from({length: 11}, randomUUID);
    await finance.query(`
      create schema auth;
      create schema extensions;
      create table auth.users (id uuid primary key);
      create function auth.uid() returns uuid language sql as
        'select nullif(current_setting(''request.jwt.claim.sub'',true),'''')::uuid';
      create table public.member_line_customer_links(organization_id uuid,customer_id uuid,line_subject_hash text,verified_at timestamptz);
      create table public.line_customer_bindings(id uuid,organization_id text,customer_uuid uuid,line_user_id_hash text,status text,verified boolean,confirmed_at timestamptz,bound_at timestamptz,unbound_at timestamptz,blocked_at timestamptz);
      create table public.member_booking_finance_identity_links(organization_id uuid,booking_organization_id uuid,booking_customer_id uuid,finance_customer_id uuid,revoked_at timestamptz);
    `);
    const migrations = [
      "20260918120000_beauty_os_foundation", "20260928112900_beauty_os_enum_adapt",
      "20260928112950_staff_auth_memberships", "20260928112975_audit_logs_actor_operational_bridge",
      "20260928113000_beauty_os_operational_foundation", "20261005120000_commerce_remote_settlement",
      "20261122120000_package_atomic_rpc_foundation", "20261122130000_package_checkout_atomic_orchestration",
      "20261122140000_package_ledger_unique_guards", "20261122210000_package_purchase_settlement_guard",
      "20261122220000_open_package_purchase_checkout", "20261122240000_guard_package_purchase_line_membership",
    ].map(m => "migrations/" + m + ".sql");
    migrations.push(
      "beauty-os/package_checkout_finance_bridge.review.sql",
      "beauty-os/special_activity_designs.sql", "beauty-os/special_activity_draws.review.sql",
      "migrations/20261204213000_special_activity_operations.sql",
      "migrations/20261204223000_special_activity_qualification_versions.sql",
      "migrations/20261204230000_special_activity_checkout_grants.sql",
      "migrations/20261205163000_course_bag_order_snapshots.sql",
      "migrations/20261205200000_course_bag_unit_ledger.sql",
      "migrations/20261205220000_course_bag_atomic_unit_checkout.sql",
      "migrations/20261206010000_course_bag_checkout_reservations.sql",
      "migrations/20261206062000_course_bag_checkout_quote.sql",
      "migrations/20261206102000_course_bag_package_quota.sql",
      "migrations/20261206103000_course_bag_member_purchase_rights.sql",
      "migrations/20261206104000_course_bag_confirm_package_purchase.sql",
      "migrations/20261206106000_course_bag_finance_package_checkout.sql",
      "migrations/20261206107000_course_bag_member_package_balance.sql",
    );
    for (const file of migrations) {
      try {
        await finance.query(await readFile(new URL("../supabase/" + file, import.meta.url), "utf8"));
      } catch (error) {
        throw Error(file + ": " + error.message, {cause: error});
      }
    }
    const identitySql = await readFile(new URL(
      "../supabase/migrations/20261116120000_line_verified_booking_source_link.sql", import.meta.url
    ), "utf8");
    for (const fn of ["line_binding_resolved_customer_id", "line_binding_customer_in_org", "customer_line_membership_is_current"]) {
      const start = identitySql.indexOf("create or replace function public." + fn + "(");
      if (start < 0) throw Error("Missing identity function " + fn);
      await finance.query(identitySql.slice(start, identitySql.indexOf("$$;", start) + 3));
    }
    const lineHash = "a".repeat(64);
    await finance.query("insert into organizations(id,name,app_id) values($1,'fixture','org-the-enjoye')", [financeOrg]);
    await finance.query("insert into locations(id,organization_id,name,app_id) values($1,$2,'fixture','test-branch')", [location, financeOrg]);
    await finance.query("insert into auth.users values($1)", [actor]);
    await finance.query("insert into staff_auth_memberships(id,user_id,auth_user_id,organization_id,role,display_name) values('fixture','staff-fixture',$1,'org-the-enjoye','MANAGER','fixture')", [actor]);
    await finance.query("insert into staff_auth_membership_locations values('fixture','test-branch')");
    await finance.query("insert into customers(id,organization_id,full_name,app_id) values($1,$2,'fixture','fixture-member')", [member, financeOrg]);
    await finance.query("insert into member_line_customer_links values($1,$2,$3,now())", [financeOrg, member, lineHash]);
    await finance.query("insert into member_booking_finance_identity_links values($1,$2,$3,$4,null)", [financeOrg,bookingOrg,bookingMember,member]);
    await finance.query("insert into services(id,organization_id,name,app_id,service_type,duration_minutes,price_minor) values($2,$1,'A','course-a','FACIAL',60,1800),($3,$1,'B','course-b','FACIAL',60,2000)", [financeOrg,course1,course2]);
    await finance.query("insert into transactions(id,organization_id,location_id,customer_id,app_id,transaction_number,status,subtotal_minor,discount_total_minor,total_minor,currency,created_by_staff_id,completed_at) values($1,$2,$3,$4,'bag-receipt','BAG-01','COMPLETED',500,0,500,'TWD','staff-fixture',now())", [award,financeOrg,location,member]);
    await finance.query("insert into special_activity_designs(id,organization_id,title,status,published_design) values($1,$2,'bag','published','{}')", [activity,financeOrg]);
    await finance.query("insert into special_activity_prize_inventory(id,activity_id,name,weight,initial_stock,remaining) values($1,$2,'1140',1,1,0)", [prize,activity]);
    const courses = [{id:course1,name:"A"}, {id:course2,name:"B"}];
    await finance.query("insert into special_activity_qualification_versions(activity_id,version,created_by,configuration) values($1,2,'fixture','{}')", [activity]);
    await finance.query("insert into course_bag_release_versions values($1,$2,2,'fixture','fixture',$3,20)", [release,activity,JSON.stringify([
      {id:prize,coursePrice:1140,courses,purchaseRule:{mode:"cumulative",limit:20}},
    ])]);
    await finance.query("insert into course_bag_order_snapshots(transaction_id,release_id) values($1,$2)", [award,release]);
    await finance.query("insert into course_bag_units(transaction_id,position,customer_id,draw_deadline,prize_id,prize_name,drawn_at,draw_request) values($1,1,$2,now()+interval '30 days',$3,'1140',now(),gen_random_uuid())", [award,member,prize]);
    await booking.query(`
      create table checkout_drafts(id uuid,customer_id uuid,location_id uuid,organization_id uuid,
        app_id text,updated_at timestamptz,status text,currency text,package_redemption jsonb,discount_total_minor integer);
      create table checkout_items(id uuid,checkout_draft_id uuid,organization_id uuid,type text,
        reference_id text,quantity integer,unit_price_minor integer,line_total_minor integer,discount_amount_minor integer);
      create table locations(id uuid,organization_id uuid,app_id text);
      create table customers(id uuid,organization_id uuid,status text);
      create table services(id uuid,organization_id uuid,app_id text);
      create table line_customer_bindings(id uuid,organization_id text,line_user_id_hash text);
      create table member_line_customer_links(customer_id uuid,organization_id uuid,line_subject_hash text,verified_at timestamptz);
    `);
    await booking.query("insert into checkout_drafts values($1,$2,$3,$4,'booked',now(),'OPEN','TWD',null,0)", [draft,bookingMember,bookingLocation,bookingOrg]);
    await booking.query("insert into checkout_items values(gen_random_uuid(),$1,$2,'SERVICE','course-a',1,1800,1800,0)", [draft,bookingOrg]);
    await booking.query("insert into locations values($1,$2,'test-branch')", [bookingLocation,bookingOrg]);
    await booking.query("insert into customers values($1,$2,'ACTIVE')", [bookingMember,bookingOrg]);
    await booking.query("insert into services values($1,$3,'course-a'),($2,$3,'course-b')", [course1,course2,bookingOrg]);
    await booking.query("insert into member_line_customer_links values($1,$2,$3,now())", [bookingMember,bookingOrg,lineHash]);
    await Promise.all([finance, second].map(client => client.query(
      "select set_config('request.jwt.claims','{\"role\":\"service_role\"}',false)"
    )));
    await run({finance,second,booking,member,actor,award,course1,course2});
  } finally {
    await Promise.all([finance?.end(), second?.end(), booking?.end()]);
    await admin.query(`drop database if exists ${financeName}`);
    await admin.query(`drop database if exists ${bookingName}`);
    await admin.end();
  }
}
