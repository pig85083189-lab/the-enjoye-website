begin;
alter table public.services add column if not exists booking_cover_url text;
commit;
