begin;
alter table public.course_cms_drafts add column if not exists display_mode text not null default 'default' check (display_mode in ('default','full_bleed'));
alter table public.course_cms_publications add column if not exists display_mode text not null default 'default' check (display_mode in ('default','full_bleed'));
alter table public.care_article_drafts add column if not exists display_mode text not null default 'default' check (display_mode in ('default','full_bleed'));
alter table public.care_article_publications add column if not exists display_mode text not null default 'default' check (display_mode in ('default','full_bleed'));
commit;
