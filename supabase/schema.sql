-- ============================================================
-- MACAR · Esquema de base de datos para Supabase
-- Pegar entero en Supabase > SQL Editor > New query > Run
-- Se puede ejecutar más de una vez sin romper nada.
-- ============================================================

-- ---------- Perfiles de usuario (nombre y rol) ----------
create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  full_name   text not null,
  role        text not null default 'usuario' check (role in ('admin','usuario')),
  created_at  timestamptz not null default now()
);

-- ¿El usuario que hace la petición es administrador?
create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;

-- Al crear un usuario en Authentication se crea su perfil.
-- El primer usuario de todos pasa a ser administrador.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, full_name, role)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email, '@', 1)),
    case when exists (select 1 from public.profiles where role = 'admin') then 'usuario' else 'admin' end
  )
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- Datos de trabajo (compartidos por todos los usuarios) ----------
create table if not exists public.obras (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  pos         double precision not null default 0,
  created_at  timestamptz not null default now()
);

create table if not exists public.machines (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  kind        text,
  ownership   text,
  obra_id     uuid references public.obras(id) on delete set null,
  pos         double precision not null default 0,
  created_at  timestamptz not null default now()
);

create table if not exists public.orders (
  id           uuid primary key default gen_random_uuid(),
  type         text not null,
  obra_id      uuid references public.obras(id) on delete set null,
  obra_name    text not null default '',
  description  text not null default '',
  notes        text not null default '',
  done         boolean not null default false,
  created_at   timestamptz not null default now(),
  resolved_at  timestamptz,
  created_by   uuid default auth.uid() references auth.users(id) on delete set null
);

-- ---------- Agenda (personal de cada usuario) ----------
create table if not exists public.agenda (
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  day         date not null,
  activity    text not null default '',
  pending     text not null default '',
  updated_at  timestamptz not null default now(),
  primary key (user_id, day)
);

-- ---------- Seguridad: nadie sin iniciar sesión ve ni toca nada ----------
alter table public.profiles enable row level security;
alter table public.obras    enable row level security;
alter table public.machines enable row level security;
alter table public.orders   enable row level security;
alter table public.agenda   enable row level security;

drop policy if exists "perfiles: leer"           on public.profiles;
drop policy if exists "perfiles: admin gestiona" on public.profiles;
create policy "perfiles: leer"           on public.profiles for select to authenticated using (true);
create policy "perfiles: admin gestiona" on public.profiles for all    to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "obras: usuarios"    on public.obras;
drop policy if exists "maquinas: usuarios" on public.machines;
drop policy if exists "pedidos: usuarios"  on public.orders;
create policy "obras: usuarios"    on public.obras    for all to authenticated using (true) with check (true);
create policy "maquinas: usuarios" on public.machines for all to authenticated using (true) with check (true);
create policy "pedidos: usuarios"  on public.orders   for all to authenticated using (true) with check (true);

drop policy if exists "agenda: la propia" on public.agenda;
create policy "agenda: la propia" on public.agenda for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ---------- Permisos: solo usuarios con sesión iniciada (anon no tiene acceso) ----------
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.profiles, public.obras, public.machines, public.orders, public.agenda to authenticated;
grant execute on function public.is_admin() to authenticated;

-- ---------- Tiempo real: avisar a los dispositivos de cada cambio ----------
do $$
declare t text;
begin
  foreach t in array array['obras','machines','orders','agenda'] loop
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- Perfiles de usuarios que ya existieran antes de ejecutar este script
insert into public.profiles (id, full_name, role)
select u.id, split_part(u.email, '@', 1),
       case when exists (select 1 from public.profiles where role = 'admin') then 'usuario' else 'admin' end
from auth.users u
where not exists (select 1 from public.profiles p where p.id = u.id)
on conflict (id) do nothing;
