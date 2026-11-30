create table public.care_article_drafts (
 id uuid primary key default gen_random_uuid(), organization_id uuid not null,
 slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug)<=120),
 title text not null, category text not null default '', html text not null default '',
 cover_url text, seo_title text, seo_description text, keywords text not null default '',
 faq jsonb not null default '[]', og_image text, canonical_url text, noindex boolean not null default false,
 related_service_id text, sort_order integer not null default 0, updated_at timestamptz not null default now(),
 unique(organization_id,slug), unique(organization_id,id)
);
create table public.care_article_publications (
 article_id uuid primary key, organization_id uuid not null, slug text not null,
 title text not null, category text not null, sanitized_html text not null,
 cover_url text, seo_title text, seo_description text, keywords text not null default '',
 faq jsonb not null default '[]', og_image text, canonical_url text, noindex boolean not null default false,
 related_service_id text, sort_order integer not null default 0, published_at timestamptz not null default now(),
 unique(organization_id,slug), foreign key(organization_id,article_id) references public.care_article_drafts(organization_id,id)
);
alter table public.care_article_drafts enable row level security;
alter table public.care_article_publications enable row level security;
revoke all on public.care_article_drafts,public.care_article_publications from public,anon,authenticated;
grant select,insert,update,delete on public.care_article_drafts,public.care_article_publications to service_role;