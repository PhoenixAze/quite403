-- ============================================================================
-- Quite — Anonim, E2E Şifrələnmiş Supabase Qrup Mesajlaşma Sxemi
-- ============================================================================
-- Yeni Supabase layihəsində SQL Editor bölməsinə yapışdırıb RUN edin.
-- Bu skript idempotentdir (təkrar icra olunsa da xəta vermir).
-- Bütün mesaj və fayllar yalnız şifrəli (AES-256-GCM ciphertext) formada saxlanılır
-- və 24 saatdan sonra verilənlər bazasından avtomatik silinir.

create extension if not exists pgcrypto with schema extensions;

-- 1. Qruplar (DM yoxdur — yalnız 10 rəqəmli ID ilə anonim qruplar)
create table if not exists public.rooms (
  id text primary key check (id ~ '^\d{10}$'),
  title_ciphertext text not null,
  title_iv text not null,
  salt text not null,
  password_verifier text not null,
  admin_token_hash text not null,
  admin_session_id text not null,
  created_at timestamptz not null default now()
);

-- 2. Təsdiqlənmiş üzvlər (yalnız nick və sessiya ID)
create table if not exists public.members (
  room_id text not null references public.rooms(id) on delete cascade,
  session_id text not null,
  nick text not null check (char_length(nick) between 2 and 24),
  role text not null check (role in ('admin', 'member')),
  token_hash text not null,
  joined_at timestamptz not null default now(),
  primary key (room_id, session_id)
);

-- 3. Giriş sorğuları (admin təsdiqi gözləyənlər)
create table if not exists public.join_requests (
  id uuid primary key default gen_random_uuid(),
  room_id text not null references public.rooms(id) on delete cascade,
  session_id text not null,
  nick text not null check (char_length(nick) between 2 and 24),
  token_hash text not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '24 hours')
);

-- 4. Şifrələnmiş fayllar metadata (faylın özü özəl Storage bucket-də şifrəli saxlanılır)
create table if not exists public.encrypted_files (
  id uuid primary key default gen_random_uuid(),
  room_id text not null references public.rooms(id) on delete cascade,
  storage_path text not null,
  iv text not null,
  meta_ciphertext text not null,
  meta_iv text not null,
  size_bytes integer not null check (size_bytes > 0 and size_bytes <= 10485760),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '24 hours')
);

-- 5. Şifrələnmiş mesajlar (server heç vaxt açıq mətn görmür)
create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  room_id text not null references public.rooms(id) on delete cascade,
  sender_session_id text not null,
  message_type text not null check (message_type in ('text', 'file')),
  ciphertext text not null,
  iv text not null,
  file_id uuid references public.encrypted_files(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '24 hours')
);

create index if not exists idx_messages_room_expires on public.messages (room_id, expires_at);
create index if not exists idx_files_room_expires on public.encrypted_files (room_id, expires_at);
create index if not exists idx_join_requests_room_status on public.join_requests (room_id, status);

-- ============================================================================
-- Rol İcazələri (yeni Supabase layihələrində 'permission denied' olmaması üçün)
-- ============================================================================
grant usage on schema public to anon, authenticated;
grant select, insert on public.rooms to anon, authenticated;
grant select, insert on public.members to anon, authenticated;
grant select, insert on public.join_requests to anon, authenticated;
grant select, insert on public.messages to anon, authenticated;
grant select, insert on public.encrypted_files to anon, authenticated;

-- ============================================================================
-- Row Level Security (RLS)
-- ============================================================================
alter table public.rooms enable row level security;
alter table public.members enable row level security;
alter table public.join_requests enable row level security;
alter table public.encrypted_files enable row level security;
alter table public.messages enable row level security;

drop policy if exists "rooms_read" on public.rooms;
create policy "rooms_read" on public.rooms for select to anon, authenticated using (true);
drop policy if exists "rooms_insert" on public.rooms;
create policy "rooms_insert" on public.rooms for insert to anon, authenticated with check (true);
drop policy if exists "rooms_delete_rpc" on public.rooms;
create policy "rooms_delete_rpc" on public.rooms for delete to anon, authenticated using (false);

drop policy if exists "members_read" on public.members;
create policy "members_read" on public.members for select to anon, authenticated using (true);
drop policy if exists "members_insert" on public.members;
create policy "members_insert" on public.members for insert to anon, authenticated with check (role = 'admin');

drop policy if exists "join_req_read" on public.join_requests;
create policy "join_req_read" on public.join_requests for select to anon, authenticated using (expires_at > now());
drop policy if exists "join_req_insert" on public.join_requests;
create policy "join_req_insert" on public.join_requests for insert to anon, authenticated with check (status = 'pending');

drop policy if exists "messages_read_active" on public.messages;
create policy "messages_read_active" on public.messages for select to anon, authenticated using (expires_at > now());
drop policy if exists "messages_insert_active" on public.messages;
create policy "messages_insert_active" on public.messages for insert to anon, authenticated with check (expires_at > now());
drop policy if exists "messages_delete_rpc" on public.messages;
create policy "messages_delete_rpc" on public.messages for delete to anon, authenticated using (false);

drop policy if exists "files_read_active" on public.encrypted_files;
create policy "files_read_active" on public.encrypted_files for select to anon, authenticated using (expires_at > now());
drop policy if exists "files_insert_active" on public.encrypted_files;
create policy "files_insert_active" on public.encrypted_files for insert to anon, authenticated with check (expires_at > now());

-- ============================================================================
-- Təhlükəsiz Admin və Üzv RPC Funksiyaları (SHA-256 token doğrulaması ilə)
-- ============================================================================
create or replace function public.sessiz_decide_join_request(
  p_room_id text,
  p_request_id uuid,
  p_decision text,
  p_admin_token text
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_room_hash text;
  v_req public.join_requests%rowtype;
begin
  if p_decision not in ('approved', 'rejected') then
    raise exception 'Yanlış qərar parametri';
  end if;

  select admin_token_hash into v_room_hash from public.rooms where id = p_room_id;
  if v_room_hash is null or v_room_hash <> encode(extensions.digest(p_admin_token, 'sha256'), 'hex') then
    raise exception 'Yalnız qrup admini icazə verə bilər';
  end if;

  select * into v_req from public.join_requests where id = p_request_id and room_id = p_room_id;
  if not found then
    return false;
  end if;

  update public.join_requests set status = p_decision where id = p_request_id;

  if p_decision = 'approved' then
    insert into public.members (room_id, session_id, nick, role, token_hash)
    values (p_room_id, v_req.session_id, v_req.nick, 'member', v_req.token_hash)
    on conflict (room_id, session_id) do update
      set nick = excluded.nick,
          token_hash = excluded.token_hash;
  end if;

  return true;
end;
$$;

create or replace function public.sessiz_remove_member(
  p_room_id text,
  p_session_id text,
  p_admin_token text
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_room public.rooms%rowtype;
begin
  select * into v_room from public.rooms where id = p_room_id;
  if not found or v_room.admin_token_hash <> encode(extensions.digest(p_admin_token, 'sha256'), 'hex') then
    raise exception 'Yalnız qrup admini üzvü çıxara bilər';
  end if;
  if v_room.admin_session_id = p_session_id then
    raise exception 'Admin özünü çıxara bilməz';
  end if;

  delete from public.members where room_id = p_room_id and session_id = p_session_id;
  return true;
end;
$$;

create or replace function public.sessiz_delete_message(
  p_room_id text,
  p_message_id uuid,
  p_token text
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token_hash text;
  v_admin_hash text;
  v_msg public.messages%rowtype;
  v_storage_path text;
begin
  v_token_hash := encode(extensions.digest(p_token, 'sha256'), 'hex');
  select admin_token_hash into v_admin_hash from public.rooms where id = p_room_id;
  select * into v_msg from public.messages where id = p_message_id and room_id = p_room_id;

  if not found then
    return false;
  end if;

  -- Yalnız admin və ya mesajın müəllifi silə bilər
  if v_admin_hash is distinct from v_token_hash and not exists (
    select 1 from public.members
    where room_id = p_room_id
      and session_id = v_msg.sender_session_id
      and token_hash = v_token_hash
  ) then
    raise exception 'Yalnız öz mesajınızı və ya admin mesajları silə bilərsiniz';
  end if;

  if v_msg.file_id is not null then
    select storage_path into v_storage_path from public.encrypted_files where id = v_msg.file_id;
    if v_storage_path is not null then
      begin
        delete from storage.objects where bucket_id = 'sessiz-files' and name = v_storage_path;
      exception
        when others then
          -- Modern Supabase blocks direct SQL deletes on storage.objects; client removes via Storage API
          null;
      end;
    end if;
    delete from public.encrypted_files where id = v_msg.file_id;
  end if;

  delete from public.messages where id = p_message_id;
  return true;
end;
$$;

create or replace function public.sessiz_destroy_room(
  p_room_id text,
  p_admin_token text
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_room_hash text;
begin
  select admin_token_hash into v_room_hash from public.rooms where id = p_room_id;
  if v_room_hash is null or v_room_hash <> encode(extensions.digest(p_admin_token, 'sha256'), 'hex') then
    raise exception 'Yalnız qrup admini qrupu silə bilər';
  end if;

  begin
    delete from storage.objects
    where bucket_id = 'sessiz-files'
      and name in (select storage_path from public.encrypted_files where room_id = p_room_id);
  exception
    when others then
      -- Modern Supabase blocks direct SQL deletes on storage.objects; client removes via Storage API
      null;
  end;

  delete from public.rooms where id = p_room_id;
  return true;
end;
$$;

-- ============================================================================
-- 24 Saatdan Sonra Avtomatik Silinmə Funksiyası & Cron İşi
-- ============================================================================
create or replace function public.sessiz_purge_expired()
returns jsonb
language plpgsql
security definer
set search_path = public, storage
as $$
declare
  v_msg_count integer := 0;
  v_file_count integer := 0;
  v_req_count integer := 0;
  v_paths text[] := array[]::text[];
begin
  select coalesce(array_agg(storage_path), array[]::text[])
    into v_paths
    from public.encrypted_files
   where expires_at <= now();

  delete from public.messages where expires_at <= now();
  get diagnostics v_msg_count = row_count;

  begin
    delete from storage.objects
    where bucket_id = 'sessiz-files'
      and name = any(v_paths);
  exception
    when others then
      -- Modern Supabase blocks direct SQL deletes on storage.objects; client removes via Storage API
      null;
  end;

  delete from public.encrypted_files where expires_at <= now();
  get diagnostics v_file_count = row_count;

  delete from public.join_requests where expires_at <= now();
  get diagnostics v_req_count = row_count;

  return jsonb_build_object(
    'deleted_messages', v_msg_count,
    'deleted_files', v_file_count,
    'deleted_requests', v_req_count,
    'deleted_storage_paths', to_jsonb(v_paths)
  );
end;
$$;

grant execute on function public.sessiz_decide_join_request(text, uuid, text, text) to anon, authenticated;
grant execute on function public.sessiz_remove_member(text, text, text) to anon, authenticated;
grant execute on function public.sessiz_delete_message(text, uuid, text) to anon, authenticated;
grant execute on function public.sessiz_destroy_room(text, text) to anon, authenticated;
grant execute on function public.sessiz_purge_expired() to anon, authenticated;

-- pg_cron avtomatik təmizləmə (aktiv deyilsə xəta vermədən xəbərdarlıq göstərir)
do $$
begin
  create extension if not exists pg_cron;
  perform cron.unschedule('sessiz-24h-purge')
  where exists (select 1 from cron.job where jobname = 'sessiz-24h-purge');

  perform cron.schedule(
    'sessiz-24h-purge',
    '*/15 * * * *',
    'select public.sessiz_purge_expired();'
  );
exception
  when others then
    raise notice 'pg_cron aktiv edilə bilmədi (%). Dashboard -> Database -> Extensions bölməsindən pg_cron aktiv edib bu bloku yenidən icra edin.', sqlerrm;
end;
$$;

-- ============================================================================
-- Şifrələnmiş Fayllar üçün Storage Bucket
-- ============================================================================
insert into storage.buckets (id, name, public)
values ('sessiz-files', 'sessiz-files', false)
on conflict (id) do nothing;

drop policy if exists "sessiz_files_insert" on storage.objects;
create policy "sessiz_files_insert" on storage.objects
  for insert to anon, authenticated with check (bucket_id = 'sessiz-files');

drop policy if exists "sessiz_files_select" on storage.objects;
create policy "sessiz_files_select" on storage.objects
  for select to anon, authenticated using (bucket_id = 'sessiz-files');

drop policy if exists "sessiz_files_delete" on storage.objects;
create policy "sessiz_files_delete" on storage.objects
  for delete to anon, authenticated using (bucket_id = 'sessiz-files');

-- ============================================================================
-- Supabase Realtime Aktivləşdirilməsi (təkrar icrada xəta vermir)
-- ============================================================================
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'messages'
  ) then
    alter publication supabase_realtime add table public.messages;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'members'
  ) then
    alter publication supabase_realtime add table public.members;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'join_requests'
  ) then
    alter publication supabase_realtime add table public.join_requests;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'rooms'
  ) then
    alter publication supabase_realtime add table public.rooms;
  end if;
end;
$$;

-- DELETE hadisələrində room_id sütununun da göndərilməsi üçün
alter table public.messages replica identity full;
