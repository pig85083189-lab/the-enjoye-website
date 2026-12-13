-- 員工加班貼紙
-- 執行位置：Booking 資料庫（the-enjoye-beauty-os-production），不是 Finance。
-- 未執行時：加班照常儲存與開放，月曆顯示預設星星貼紙，選的貼紙不會存下來。
-- 執行後：員工在「我的排休 → 加班開放」選的貼紙會存下來並顯示在行事曆。

alter table public.booking_staff_overtime_slots
  add column if not exists sticker text not null default 'star';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'booking_staff_overtime_sticker_check'
      and conrelid = 'public.booking_staff_overtime_slots'::regclass
  ) then
    alter table public.booking_staff_overtime_slots
      add constraint booking_staff_overtime_sticker_check
      check (sticker in ('star','moon','heart','flower','coffee','music','spa','scissors'));
  end if;
end $$;

-- 驗證（唯讀）：
-- select column_name, column_default from information_schema.columns
-- where table_schema='public' and table_name='booking_staff_overtime_slots' and column_name='sticker';
