-- Migración 37
-- Equipo y permisos del panel de Académica + banner/anuncios del inicio.
--
-- Crea:
--   1. admin_team        Quién tiene acceso al panel, con qué rol y si está activo.
--   2. admin_audit_log   Registro de acciones sensibles (accesos, banner).
--   3. home_banners      Anuncios del carrusel de la página principal.
--
-- IMPORTANTE:
--   - Ejecute primero en un entorno de prueba.
--   - Las tres tablas son solo para el backend (service_role): RLS activo y sin
--     políticas ni permisos para anon/authenticated.
--   - Es compatible hacia atrás: mientras esta migración no esté aplicada, el
--     código trata a todo usuario con app_metadata.role = 'admin' como administrador.
--   - Reversión: ver el bloque comentado al final.

begin;

-- --------------------------------------------------------------------------
-- 1. Equipo del panel
-- --------------------------------------------------------------------------
create table if not exists public.admin_team (
  user_id        uuid primary key references auth.users(id) on delete cascade,
  email          text not null unique,
  display_name   text,
  role           text not null default 'editor'
                 check (role in ('admin', 'editor', 'moderator')),
  is_active      boolean not null default true,
  created_at     timestamptz not null default now(),
  created_by     uuid references auth.users(id) on delete set null,
  deactivated_at timestamptz
);

create index if not exists idx_admin_team_role on public.admin_team (role) where is_active;

-- Quienes ya son administradores (app_metadata.role = 'admin') entran al equipo
-- como administradores activos, para que nadie quede fuera.
insert into public.admin_team (user_id, email, display_name, role, is_active)
select u.id, u.email, split_part(u.email, '@', 1), 'admin', true
from auth.users as u
where u.raw_app_meta_data ->> 'role' = 'admin'
  and u.email is not null
on conflict (user_id) do nothing;

-- --------------------------------------------------------------------------
-- 2. Registro de actividad
-- --------------------------------------------------------------------------
create table if not exists public.admin_audit_log (
  id          bigserial primary key,
  actor_id    uuid references auth.users(id) on delete set null,
  actor_email text,
  action      text not null,
  target      text not null,
  detail      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);

create index if not exists idx_admin_audit_log_created_at
  on public.admin_audit_log (created_at desc);

-- --------------------------------------------------------------------------
-- 3. Anuncios del carrusel de inicio
-- --------------------------------------------------------------------------
create table if not exists public.home_banners (
  id           bigserial primary key,
  kind         text not null default 'announcement'
               check (kind in ('welcome', 'announcement')),
  title        text not null check (char_length(btrim(title)) between 1 and 80),
  highlight    text check (highlight is null or char_length(highlight) <= 80),
  body         text check (body is null or char_length(body) <= 220),
  cta_label    text check (cta_label is null or char_length(cta_label) <= 30),
  cta_href     text check (
                 cta_href is null
                 or cta_href ~ '^/[^/]'
                 or cta_href = '/'
                 or cta_href ~ '^https://'
                 or cta_href ~ '^#[A-Za-z0-9_-]+$'
               ),
  image_url    text check (
                 image_url is null
                 or image_url ~ '^/[^/]'
                 or image_url ~ '^https://'
               ),
  image_alt    text check (image_alt is null or char_length(image_alt) <= 140),
  is_active    boolean not null default true,
  starts_on    date,
  ends_on      date,
  sort_order   integer not null default 0,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint home_banners_dates_check
    check (starts_on is null or ends_on is null or ends_on >= starts_on),
  constraint home_banners_cta_pair_check
    check ((cta_label is null) = (cta_href is null))
);

-- Solo puede existir un banner de bienvenida.
create unique index if not exists home_banners_one_welcome
  on public.home_banners (kind) where kind = 'welcome';

create index if not exists idx_home_banners_order
  on public.home_banners (sort_order, id);

-- Banner de bienvenida con el texto actual del inicio.
insert into public.home_banners (
  kind, title, highlight, body, cta_label, cta_href, image_url, image_alt, is_active, sort_order
)
select
  'welcome',
  '¿Planchas y reseñas?',
  'Todo en un solo lugar.',
  'La experiencia de generaciones, organizada para que estudies mejor y evites la trika.',
  'Explorar planchas',
  '#planchas',
  '/img/mascota.png',
  'Mascota Trika',
  true,
  0
where not exists (select 1 from public.home_banners where kind = 'welcome');

-- --------------------------------------------------------------------------
-- 4. Acceso: solo backend
-- --------------------------------------------------------------------------
alter table public.admin_team       enable row level security;
alter table public.admin_audit_log  enable row level security;
alter table public.home_banners     enable row level security;

revoke all on public.admin_team      from anon, authenticated;
revoke all on public.admin_audit_log from anon, authenticated;
revoke all on public.home_banners    from anon, authenticated;
revoke all on sequence public.admin_audit_log_id_seq from anon, authenticated;
revoke all on sequence public.home_banners_id_seq    from anon, authenticated;

grant all on public.admin_team      to service_role;
grant all on public.admin_audit_log to service_role;
grant all on public.home_banners    to service_role;
grant usage, select on sequence public.admin_audit_log_id_seq to service_role;
grant usage, select on sequence public.home_banners_id_seq    to service_role;

commit;

-- --------------------------------------------------------------------------
-- Reversión (solo si hace falta; borra estos datos):
--   begin;
--   drop table if exists public.home_banners;
--   drop table if exists public.admin_audit_log;
--   drop table if exists public.admin_team;
--   commit;
-- --------------------------------------------------------------------------
