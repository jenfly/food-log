-- Run once in the Supabase SQL editor (shared project used by Meal Planner, Journal and Well Tended).
-- See data-and-sync.md for how the fields are used.
create table public.foods (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null,
  brand text,
  base_qty numeric not null check (base_qty > 0),
  base_unit text not null,
  calories numeric not null,
  nutrients jsonb not null default '{}',
  units jsonb not null default '[]',
  source text not null check (source in ('csv', 'track_screenshot', 'label_photo', 'manual')),
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (user_id, id)
);

-- Added for recipes (see combos-and-recipes.md). Run this once on a database made before then:
--   alter table public.foods add column recipe jsonb;
alter table public.foods add column recipe jsonb;

-- Added for food photos (Dec 16, 2026). Safe on a table that already has data; run it before
-- releasing app version v17, since the app now sends `thumb` with every food:
alter table public.foods
  add column if not exists thumb text
  check (thumb like 'data:image/%' and length(thumb) <= 20000);

create table public.entries (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  log_date date not null,
  slot text not null check (slot in ('breakfast', 'am_snack', 'lunch', 'pm_snack', 'dinner', 'late_snack')),
  food_id uuid not null,
  food_name text not null,
  qty numeric not null check (qty > 0),
  unit text not null,
  calories numeric not null,
  nutrients jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  foreign key (user_id, food_id) references public.foods (user_id, id)
);
create index on public.entries (user_id, log_date);

create table public.combos (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null,
  items jsonb not null default '[]',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create function public.food_log_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at = now();
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['foods', 'entries', 'combos'] loop
    execute format('create index on public.%I (user_id, updated_at, id)', t);
    execute format('create trigger touch before insert or update on public.%I
      for each row execute function public.food_log_touch()', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy own_rows on public.%I for all to authenticated
      using ((select auth.uid()) = user_id)
      with check ((select auth.uid()) = user_id)', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update on public.%I to authenticated', t);
  end loop;
end $$;
