-- 活動外觀設計（2026-12-12）
-- 執行位置：Finance（the-enjoye-beauty-os，bfzquejrtgqzzarhkiya）SQL Editor。不要在 Booking 執行。
-- 用途：ticket_game_activities 新增 appearance jsonb，存後台「外觀設計」，
--       會員站讀同一張表套用。null＝還沒設計外觀，會員站用預設外觀。
-- appearance 結構（version 1）：
--   {
--     "version": 1,
--     "coverUrl": "https 圖片網址，空字串表示不用",
--     "coverPath": "storage bucket special-activity-media 路徑，空字串表示不用",
--     "coverEmoji": "沒封面圖時顯示的圖案",
--     "primaryColor": "#RRGGBB",
--     "buttonText": "參加按鈕文字",
--     "winTitle": "抽中畫面標題",
--     "winText": "抽中畫面文字",
--     "gameStyle": {
--       "bagEmoji": "福袋圖案", "bagColor": "#RRGGBB",
--       "wheelColors": ["#RRGGBB", "...2-8 色"],
--       "scratchCoverColor": "#RRGGBB", "scratchText": "刮開前文字",
--       "directEmoji": "直接發送票券圖案"
--     }
--   }
-- 冪等：可重複執行，不會清掉已存外觀、不動舊外觀設計資料表。
-- 執行前：後台外觀設計只能預覽、不能儲存（fail-closed）；活動設計、結帳、抽獎資格不受影響。

alter table public.ticket_game_activities
  add column if not exists appearance jsonb;

comment on column public.ticket_game_activities.appearance is
  '活動外觀設計 version 1：coverUrl/coverPath/coverEmoji/primaryColor/buttonText/winTitle/winText/gameStyle{bagEmoji,bagColor,wheelColors,scratchCoverColor,scratchText,directEmoji}。null＝預設外觀。';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'ticket_game_activities_appearance_object_check'
      and conrelid = 'public.ticket_game_activities'::regclass
  ) then
    alter table public.ticket_game_activities
      add constraint ticket_game_activities_appearance_object_check
      check (appearance is null or jsonb_typeof(appearance) = 'object');
  end if;
end $$;

-- ===== 驗證查詢（執行後看結果）=====
-- 預期：1 列，column_name=appearance、data_type=jsonb、is_nullable=YES。
select column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public'
  and table_name = 'ticket_game_activities'
  and column_name = 'appearance';

-- 預期：1 列，conname=ticket_game_activities_appearance_object_check。
select conname
from pg_constraint
where conrelid = 'public.ticket_game_activities'::regclass
  and conname = 'ticket_game_activities_appearance_object_check';

-- 預期：total_activities 為現有活動數；with_appearance 剛執行時通常是 0，
--       在後台儲存外觀後會增加。appearance 為 null 的活動會員站用預設外觀。
select
  count(*) as total_activities,
  count(appearance) as with_appearance
from public.ticket_game_activities;

-- 預期：每個活動一列；還沒設計外觀的 appearance 是 null。
select id, name, game_type, status, appearance
from public.ticket_game_activities
order by updated_at desc
limit 20;
