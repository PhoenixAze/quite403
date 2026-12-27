-- ============================================================================
-- Quite — Hardened Anonymous E2E Group Messaging Schema (Supabase)
-- ============================================================================
-- Paste into the SQL Editor in a new or existing Supabase project and click RUN.
-- This script is idempotent (safe to run multiple times without errors).
--
-- Security model:
--   1. Direct anon/authenticated SELECT, INSERT, UPDATE, and DELETE permissions
--      on all tables are revoked (default-deny RLS).
--   2. All operations go exclusively through SECURITY DEFINER RPC functions that
--      verify tokens (admin_token_hash / token_hash are never returned to clients).
--   3. Founder (rooms.admin_token_hash) and promoted co-admins (members.role = 'admin')
--      both hold admin privileges; only the founder can demote/remove co-admins
--      or permanently destroy the room.
--   4. Unique case-insensitive nicknames per group across active members and
--      pending join requests.
--   5. Join requests verify password_verifier on the server; 5 consecutive wrong
--      attempts (20 per group) trigger a 15-minute temporary lockout.
--   6. Per-member anti-flood, slow-mode, burst limit, and admin mute checks are
--      enforced server-side on message send and file upload.
--   7. Admin controls: promote/demote admins, mute/unmute, rotate password
--      (with key version bump), rename group, adjust file limit (1-100 MB) and
--      toggle uploads, lock new joins, clear history, and reset lockouts.
--   8. Messages and files are automatically deleted after 24 hours.

create extension if not exists pgcrypto with schema extensions;

-- 1. Groups (no DMs — anonymous groups identified by a 10-digit ID)
create table if not exists public.rooms (
  id text primary key check (id ~ '^\d{10}$'),
  title_ciphertext text not null check (char_length(title_ciphertext) between 1 and 4096),
  title_iv text not null check (char_length(title_iv) between 1 and 256),
  salt text not null check (char_length(salt) between 1 and 256),
  password_verifier text not null check (password_verifier ~ '^[0-9a-f]{64}$'),
  admin_token_hash text not null check (admin_token_hash ~ '^[0-9a-f]{64}$'),
  admin_session_id text not null check (char_length(admin_session_id) between 8 and 80),
  max_file_mb integer not null default 10 check (max_file_mb between 1 and 100),
  allow_files boolean not null default true,
  allow_joins boolean not null default true,
  is_public boolean not null default false,
  require_approval boolean not null default true,
  public_key_envelope text check (public_key_envelope is null or char_length(public_key_envelope) <= 2048),
  slow_mode_seconds integer not null default 1 check (slow_mode_seconds between 0 and 60),
  max_msgs_per_window integer not null default 6 check (max_msgs_per_window between 2 and 20),
  password_version integer not null default 1 check (password_version >= 1),
  created_at timestamptz not null default now()
);

-- Idempotent migrations for existing rooms table
alter table public.rooms add column if not exists max_file_mb integer not null default 10;
alter table public.rooms add column if not exists allow_files boolean not null default true;
alter table public.rooms add column if not exists allow_joins boolean not null default true;
alter table public.rooms add column if not exists is_public boolean not null default false;
alter table public.rooms add column if not exists require_approval boolean not null default true;
alter table public.rooms add column if not exists public_key_envelope text;
alter table public.rooms add column if not exists slow_mode_seconds integer not null default 1;
alter table public.rooms add column if not exists max_msgs_per_window integer not null default 6;
alter table public.rooms add column if not exists password_version integer not null default 1;
alter table public.rooms drop constraint if exists rooms_max_file_mb_check;
alter table public.rooms add constraint rooms_max_file_mb_check check (max_file_mb between 1 and 100);

-- 2. Approved members
create table if not exists public.members (
  room_id text not null references public.rooms(id) on delete cascade,
  session_id text not null check (char_length(session_id) between 8 and 80),
  nick text not null check (char_length(nick) between 2 and 24),
  role text not null check (role in ('admin', 'member')),
  token_hash text not null check (token_hash ~ '^[0-9a-f]{64}$'),
  muted_until timestamptz,
  joined_at timestamptz not null default now(),
  primary key (room_id, session_id)
);

alter table public.members add column if not exists muted_until timestamptz;

-- 3. Join requests (pending admin approval)
create table if not exists public.join_requests (
  id uuid primary key default gen_random_uuid(),
  room_id text not null references public.rooms(id) on delete cascade,
  session_id text not null check (char_length(session_id) between 8 and 80),
  nick text not null check (char_length(nick) between 2 and 24),
  note text not null default '' check (char_length(note) <= 280),
  is_public_join boolean not null default false,
  requester_pubkey text check (requester_pubkey is null or char_length(requester_pubkey) <= 1024),
  encrypted_room_key text check (encrypted_room_key is null or char_length(encrypted_room_key) <= 4096),
  key_wrap_iv text check (key_wrap_iv is null or char_length(key_wrap_iv) <= 256),
  approver_pubkey text check (approver_pubkey is null or char_length(approver_pubkey) <= 1024),
  token_hash text not null check (token_hash ~ '^[0-9a-f]{64}$'),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '24 hours')
);

-- Idempotent migrations for existing join_requests table
alter table public.join_requests add column if not exists note text not null default '';
alter table public.join_requests add column if not exists is_public_join boolean not null default false;
alter table public.join_requests add column if not exists requester_pubkey text;
alter table public.join_requests add column if not exists encrypted_room_key text;
alter table public.join_requests add column if not exists key_wrap_iv text;
alter table public.join_requests add column if not exists approver_pubkey text;

-- 4. Encrypted file metadata
create table if not exists public.encrypted_files (
  id uuid primary key default gen_random_uuid(),
  room_id text not null references public.rooms(id) on delete cascade,
  storage_path text not null unique check (char_length(storage_path) between 1 and 256),
  iv text not null check (char_length(iv) between 1 and 256),
  meta_ciphertext text not null check (char_length(meta_ciphertext) between 1 and 8192),
  meta_iv text not null check (char_length(meta_iv) between 1 and 256),
  size_bytes integer not null check (size_bytes > 0 and size_bytes <= 104857600),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '24 hours')
);
alter table public.encrypted_files drop constraint if exists encrypted_files_size_bytes_check;
alter table public.encrypted_files add constraint encrypted_files_size_bytes_check check (size_bytes > 0 and size_bytes <= 104857600);

-- 5. Encrypted messages (server never sees plaintext)
create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  room_id text not null references public.rooms(id) on delete cascade,
  sender_session_id text not null check (char_length(sender_session_id) between 8 and 80),
  message_type text not null check (message_type in ('text', 'file')),
  ciphertext text not null check (char_length(ciphertext) between 1 and 65536),
  iv text not null check (char_length(iv) between 1 and 256),
  file_id uuid references public.encrypted_files(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '24 hours')
);

-- Latest-page reads and per-room deletes
create index if not exists idx_messages_room_created on public.messages (room_id, created_at desc);
-- Replaced by idx_messages_room_created (one index less to maintain on every insert)
drop index if exists public.idx_messages_room_expires;
-- Batched purge looks rows up by expiry across all rooms
create index if not exists idx_messages_expires on public.messages (expires_at);
-- Needed by "on delete set null" when files are purged
create index if not exists idx_messages_file on public.messages (file_id) where file_id is not null;
create index if not exists idx_files_expires on public.encrypted_files (expires_at);
create index if not exists idx_join_requests_expires on public.join_requests (expires_at);
create index if not exists idx_messages_room_sender_created on public.messages (room_id, sender_session_id, created_at desc);
create index if not exists idx_files_room_expires on public.encrypted_files (room_id, expires_at);
create index if not exists idx_join_requests_room_status on public.join_requests (room_id, status);
create index if not exists idx_members_room_token on public.members (room_id, token_hash);
create unique index if not exists idx_members_room_nick_lower on public.members (room_id, lower(btrim(nick)));

-- 6. Failed password attempts and temporary lockout
create table if not exists public.join_attempts (
  room_id text not null references public.rooms(id) on delete cascade,
  scope_key text not null check (char_length(scope_key) between 1 and 80),
  failed_count integer not null default 0 check (failed_count >= 0),
  locked_until timestamptz,
  updated_at timestamptz not null default now(),
  primary key (room_id, scope_key)
);

-- ============================================================================
-- LOCK DOWN direct table access (RPC functions only)
-- ============================================================================
alter table public.rooms enable row level security;
alter table public.members enable row level security;
alter table public.join_requests enable row level security;
alter table public.encrypted_files enable row level security;
alter table public.messages enable row level security;
alter table public.join_attempts enable row level security;

revoke all on table public.rooms from public, anon, authenticated;
revoke all on table public.members from public, anon, authenticated;
revoke all on table public.join_requests from public, anon, authenticated;
revoke all on table public.encrypted_files from public, anon, authenticated;
revoke all on table public.messages from public, anon, authenticated;
revoke all on table public.join_attempts from public, anon, authenticated;

drop policy if exists "rooms_read" on public.rooms;
drop policy if exists "rooms_insert" on public.rooms;
drop policy if exists "rooms_delete_rpc" on public.rooms;
drop policy if exists "members_read" on public.members;
drop policy if exists "members_insert" on public.members;
drop policy if exists "join_req_read" on public.join_requests;
drop policy if exists "join_req_insert" on public.join_requests;
drop policy if exists "messages_read_active" on public.messages;
drop policy if exists "messages_insert_active" on public.messages;
drop policy if exists "messages_delete_rpc" on public.messages;
drop policy if exists "files_read_active" on public.encrypted_files;
drop policy if exists "files_insert_active" on public.encrypted_files;

grant usage on schema public to anon, authenticated;

-- ============================================================================
-- Internal helper functions (not executable by clients)
-- ============================================================================
create or replace function public._sessiz_sha256_hex(p_value text)
returns text
language sql
immutable
strict
set search_path = extensions
as $$
  select encode(extensions.digest(p_value, 'sha256'), 'hex');
$$;

revoke all on function public._sessiz_sha256_hex(text) from public, anon, authenticated;

create or replace function public._sessiz_member_session(p_room_id text, p_token text)
returns text
language sql
security definer
set search_path = public, extensions
as $$
  select session_id from public.members
  where room_id = p_room_id
    and token_hash = public._sessiz_sha256_hex(p_token)
  limit 1;
$$;

revoke all on function public._sessiz_member_session(text, text) from public, anon, authenticated;

create or replace function public._sessiz_is_owner(p_room_id text, p_token text)
returns boolean
language sql
security definer
set search_path = public, extensions
as $$
  select exists (
    select 1 from public.rooms
    where id = p_room_id
      and admin_token_hash = public._sessiz_sha256_hex(p_token)
  ) or exists (
    select 1 from public.rooms r
    join public.members m on m.room_id = r.id and m.session_id = r.admin_session_id
    where r.id = p_room_id
      and m.token_hash = public._sessiz_sha256_hex(p_token)
  );
$$;

revoke all on function public._sessiz_is_owner(text, text) from public, anon, authenticated;

-- Admin = room founder OR any promoted member with role = 'admin'
create or replace function public._sessiz_is_admin(p_room_id text, p_token text)
returns boolean
language sql
security definer
set search_path = public, extensions
as $$
  select exists (
    select 1 from public.rooms
    where id = p_room_id
      and admin_token_hash = public._sessiz_sha256_hex(p_token)
  ) or exists (
    select 1 from public.members
    where room_id = p_room_id
      and role = 'admin'
      and token_hash = public._sessiz_sha256_hex(p_token)
  );
$$;

revoke all on function public._sessiz_is_admin(text, text) from public, anon, authenticated;

create or replace function public._sessiz_room_json(p_room public.rooms, p_include_verifier boolean default false)
returns jsonb
language sql
immutable
as $$
  select case when p_include_verifier then
    jsonb_build_object(
      'id', p_room.id,
      'title_ciphertext', p_room.title_ciphertext,
      'title_iv', p_room.title_iv,
      'salt', p_room.salt,
      'password_verifier', p_room.password_verifier,
      'owner_session_id', p_room.admin_session_id,
      'created_at', p_room.created_at,
      'settings', jsonb_build_object(
        'max_file_mb', p_room.max_file_mb,
        'allow_files', p_room.allow_files,
        'allow_joins', p_room.allow_joins,
        'is_public', p_room.is_public,
        'require_approval', p_room.require_approval,
        'slow_mode_seconds', p_room.slow_mode_seconds,
        'max_msgs_per_window', p_room.max_msgs_per_window,
        'password_version', p_room.password_version
      )
    )
  else
    jsonb_build_object(
      'id', p_room.id,
      'title_ciphertext', p_room.title_ciphertext,
      'title_iv', p_room.title_iv,
      'salt', p_room.salt,
      'owner_session_id', p_room.admin_session_id,
      'created_at', p_room.created_at,
      'settings', jsonb_build_object(
        'max_file_mb', p_room.max_file_mb,
        'allow_files', p_room.allow_files,
        'allow_joins', p_room.allow_joins,
        'is_public', p_room.is_public,
        'require_approval', p_room.require_approval,
        'slow_mode_seconds', p_room.slow_mode_seconds,
        'max_msgs_per_window', p_room.max_msgs_per_window,
        'password_version', p_room.password_version
      )
    )
  end;
$$;

revoke all on function public._sessiz_room_json(public.rooms, boolean) from public, anon, authenticated;

-- ============================================================================
-- Public / Token-Verified RPC Functions
-- ============================================================================

-- 1. Room lookup (omits password_verifier and title)
create or replace function public.sessiz_lookup_room(p_room_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.rooms%rowtype;
begin
  if p_room_id is null or p_room_id !~ '^\d{10}$' then
    raise exception 'Group ID must be exactly 10 digits';
  end if;

  select * into v_room from public.rooms where id = p_room_id;
  if not found then
    return null;
  end if;

  return jsonb_build_object(
    'id', v_room.id,
    'salt', v_room.salt,
    'created_at', v_room.created_at,
    'allow_joins', v_room.allow_joins,
    'is_public', v_room.is_public,
    'require_approval', v_room.require_approval,
    'password_version', v_room.password_version
  );
end;
$$;

-- 2. Get current room state (member or admin)
create or replace function public.sessiz_get_room_state(p_room_id text, p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_room public.rooms%rowtype;
begin
  if not public._sessiz_is_admin(p_room_id, coalesce(p_token, ''))
     and public._sessiz_member_session(p_room_id, coalesce(p_token, '')) is null then
    raise exception 'Access denied';
  end if;

  select * into v_room from public.rooms where id = p_room_id;
  if not found then
    return null;
  end if;

  return public._sessiz_room_json(v_room, false);
end;
$$;

-- 3. Create a new group (atomic)
create or replace function public.sessiz_create_room(
  p_id text,
  p_title_ciphertext text,
  p_title_iv text,
  p_salt text,
  p_password_verifier text,
  p_admin_token_hash text,
  p_member_token_hash text,
  p_admin_session_id text,
  p_admin_nick text,
  p_is_public boolean default false,
  p_require_approval boolean default true,
  p_public_key_envelope text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_nick text := regexp_replace(btrim(coalesce(p_admin_nick, '')), '\s+', ' ', 'g');
  v_is_public boolean := coalesce(p_is_public, false);
  v_require_approval boolean := coalesce(p_require_approval, true);
  v_envelope text := null;
  v_room public.rooms%rowtype;
begin
  if p_id is null or p_id !~ '^\d{10}$' then
    raise exception 'Group ID must be exactly 10 digits';
  end if;
  if char_length(v_nick) < 2 or char_length(v_nick) > 24 then
    raise exception 'Nickname must be between 2 and 24 characters';
  end if;
  if p_password_verifier !~ '^[0-9a-f]{64}$'
     or p_admin_token_hash !~ '^[0-9a-f]{64}$'
     or p_member_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid cryptographic hash format';
  end if;
  if v_is_public and not v_require_approval then
    if p_public_key_envelope is null or char_length(p_public_key_envelope) < 20 or char_length(p_public_key_envelope) > 2048 then
      raise exception 'Public instant-join room key envelope is required';
    end if;
    v_envelope := p_public_key_envelope;
  end if;

  insert into public.rooms (
    id, title_ciphertext, title_iv, salt, password_verifier, admin_token_hash, admin_session_id, is_public, require_approval, public_key_envelope
  )
  values (
    p_id, p_title_ciphertext, p_title_iv, p_salt, p_password_verifier, p_admin_token_hash, p_admin_session_id, v_is_public, v_require_approval, v_envelope
  )
  returning * into v_room;

  insert into public.members (room_id, session_id, nick, role, token_hash)
  values (p_id, p_admin_session_id, v_nick, 'admin', p_member_token_hash);

  return public._sessiz_room_json(v_room, true);
end;
$$;

-- 4. Submit join request (lockout + unique nick + allow_joins check + server password_verifier)
create or replace function public.sessiz_submit_join_request(
  p_room_id text,
  p_session_id text,
  p_nick text,
  p_token_hash text,
  p_password_verifier text,
  p_client_id text default '',
  p_note text default '',
  p_requester_pubkey text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_max_client_attempts constant integer := 5;
  v_max_global_attempts constant integer := 20;
  v_lock_interval constant interval := interval '15 minutes';
  v_room public.rooms%rowtype;
  v_nick text := regexp_replace(btrim(coalesce(p_nick, '')), '\s+', ' ', 'g');
  v_note text := left(btrim(coalesce(p_note, '')), 280);
  v_is_public_join boolean := (p_password_verifier is null or btrim(p_password_verifier) = '');
  v_client_scope text;
  v_global_scope text := '__room_global__';
  v_client_attempt public.join_attempts%rowtype;
  v_global_attempt public.join_attempts%rowtype;
  v_next_client integer := 0;
  v_next_global integer := 0;
  v_lock_until timestamptz;
  v_req public.join_requests%rowtype;
begin
  if p_room_id is null or p_room_id !~ '^\d{10}$' then
    return jsonb_build_object('ok', false, 'error_code', 'invalid_input', 'message', 'Invalid group ID.');
  end if;
  if char_length(v_nick) < 2 or char_length(v_nick) > 24 then
    return jsonb_build_object('ok', false, 'error_code', 'invalid_input', 'message', 'Nickname must be between 2 and 24 characters.');
  end if;
  if p_token_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'error_code', 'invalid_input', 'message', 'Invalid request data.');
  end if;

  -- Serializes joins per room (attempt counters, limits) without blocking
  -- message/member inserts, whose foreign key only needs FOR KEY SHARE.
  select * into v_room from public.rooms where id = p_room_id for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'error_code', 'not_found', 'message', 'Group not found.');
  end if;

  if not v_room.allow_joins then
    return jsonb_build_object('ok', false, 'error_code', 'joins_locked', 'message', 'The admin has temporarily paused new joins for this group.');
  end if;

  if v_is_public_join then
    if not v_room.is_public then
      return jsonb_build_object('ok', false, 'error_code', 'password_required', 'message', 'This group requires a password to join.');
    end if;
    if v_room.require_approval and (p_requester_pubkey is null or char_length(p_requester_pubkey) < 20 or char_length(p_requester_pubkey) > 1024) then
      return jsonb_build_object('ok', false, 'error_code', 'invalid_input', 'message', 'A valid public key is required to request entry to a public group.');
    end if;
  else
    if p_password_verifier !~ '^[0-9a-f]{64}$' then
      return jsonb_build_object('ok', false, 'error_code', 'invalid_input', 'message', 'Invalid request data.');
    end if;

    if char_length(btrim(coalesce(p_client_id, ''))) < 8 then
      return jsonb_build_object('ok', false, 'error_code', 'invalid_input', 'message', 'Missing client ID.');
    end if;

    v_client_scope := 'cli:' || left(public._sessiz_sha256_hex(btrim(p_client_id)), 24);

    select * into v_client_attempt from public.join_attempts where room_id = p_room_id and scope_key = v_client_scope;
    if found and v_client_attempt.locked_until is not null and v_client_attempt.locked_until > now() then
      return jsonb_build_object(
        'ok', false,
        'error_code', 'locked_out',
        'locked_until', v_client_attempt.locked_until,
        'remaining_attempts', 0,
        'message', 'Too many wrong password attempts. Joining this group is temporarily locked.'
      );
    end if;

    select * into v_global_attempt from public.join_attempts where room_id = p_room_id and scope_key = v_global_scope;
    if found and v_global_attempt.locked_until is not null and v_global_attempt.locked_until > now() then
      return jsonb_build_object(
        'ok', false,
        'error_code', 'locked_out',
        'locked_until', v_global_attempt.locked_until,
        'remaining_attempts', 0,
        'message', 'Too many failed attempts recorded. This group is temporarily in protection mode.'
      );
    end if;

    if v_room.password_verifier <> p_password_verifier then
      v_next_client := coalesce(
        case when v_client_attempt.locked_until is not null and v_client_attempt.locked_until <= now() then 0 else v_client_attempt.failed_count end,
        0
      ) + 1;
      v_next_global := coalesce(
        case when v_global_attempt.locked_until is not null and v_global_attempt.locked_until <= now() then 0 else v_global_attempt.failed_count end,
        0
      ) + 1;

      v_lock_until := now() + v_lock_interval;

      if v_next_client >= v_max_client_attempts then
        insert into public.join_attempts (room_id, scope_key, failed_count, locked_until, updated_at)
        values (p_room_id, v_client_scope, 0, v_lock_until, now())
        on conflict (room_id, scope_key) do update
          set failed_count = 0, locked_until = v_lock_until, updated_at = now();
      else
        insert into public.join_attempts (room_id, scope_key, failed_count, locked_until, updated_at)
        values (p_room_id, v_client_scope, v_next_client, null, now())
        on conflict (room_id, scope_key) do update
          set failed_count = v_next_client, locked_until = null, updated_at = now();
      end if;

      if v_next_global >= v_max_global_attempts then
        insert into public.join_attempts (room_id, scope_key, failed_count, locked_until, updated_at)
        values (p_room_id, v_global_scope, 0, v_lock_until, now())
        on conflict (room_id, scope_key) do update
          set failed_count = 0, locked_until = v_lock_until, updated_at = now();
      else
        insert into public.join_attempts (room_id, scope_key, failed_count, locked_until, updated_at)
        values (p_room_id, v_global_scope, v_next_global, null, now())
        on conflict (room_id, scope_key) do update
          set failed_count = v_next_global, locked_until = null, updated_at = now();
      end if;

      if v_next_client >= v_max_client_attempts then
        return jsonb_build_object(
          'ok', false,
          'error_code', 'locked_out',
          'locked_until', v_lock_until,
          'remaining_attempts', 0,
          'message', '5 consecutive wrong password attempts. Joining this group is locked for 15 minutes.'
        );
      end if;

      if v_next_global >= v_max_global_attempts then
        return jsonb_build_object(
          'ok', false,
          'error_code', 'locked_out',
          'locked_until', v_lock_until,
          'remaining_attempts', 0,
          'message', 'Too many failed attempts recorded. This group is locked for 15 minutes.'
        );
      end if;

      return jsonb_build_object(
        'ok', false,
        'error_code', 'wrong_password',
        'remaining_attempts', greatest(0, v_max_client_attempts - v_next_client),
        'message', format('Incorrect group password. Remaining attempts: %s', greatest(0, v_max_client_attempts - v_next_client))
      );
    end if;

    delete from public.join_attempts where room_id = p_room_id and scope_key = v_client_scope;
  end if;

  -- Enforce unique case-insensitive nickname against active members & pending join requests
  if exists (
    select 1 from public.members
    where room_id = p_room_id
      and session_id <> p_session_id
      and lower(btrim(nick)) = lower(v_nick)
  ) or exists (
    select 1 from public.join_requests
    where room_id = p_room_id
      and session_id <> p_session_id
      and status = 'pending'
      and expires_at > now()
      and lower(btrim(nick)) = lower(v_nick)
  ) then
    return jsonb_build_object(
      'ok', false,
      'error_code', 'nick_taken',
      'message', format('The nickname "%s" is already taken in this group. Choose another nickname.', v_nick)
    );
  end if;

  if not v_room.require_approval then
    if exists (
      select 1 from public.members
      where room_id = p_room_id and session_id = p_session_id
    ) then
      return jsonb_build_object('ok', false, 'error_code', 'invalid_input', 'message', 'This session ID is already active in the group. Please try again.');
    end if;

    -- True only if a 100th member exists; stops reading there
    if exists (select 1 from public.members where room_id = p_room_id offset 99) then
      return jsonb_build_object('ok', false, 'error_code', 'too_many_requests', 'message', 'Group member limit (100) reached.');
    end if;
    if v_is_public_join and v_room.public_key_envelope is null then
      return jsonb_build_object('ok', false, 'error_code', 'invalid_input', 'message', 'This public group needs an admin to update its settings before instant join is ready.');
    end if;

    insert into public.members (room_id, session_id, nick, role, token_hash)
    values (p_room_id, p_session_id, v_nick, 'member', p_token_hash);

    return jsonb_build_object(
      'ok', true,
      'auto_approved', true,
      'public_key_envelope', case when v_is_public_join then v_room.public_key_envelope else null end,
      'request', jsonb_build_object(
        'id', gen_random_uuid(),
        'room_id', p_room_id,
        'session_id', p_session_id,
        'nick', v_nick,
        'note', v_note,
        'is_public_join', v_is_public_join,
        'status', 'approved',
        'created_at', now(),
        'expires_at', now() + interval '24 hours'
      ),
      'room', public._sessiz_room_json(v_room, false)
    );
  end if;

  -- Expired rows are left to sessiz_purge_expired()
  delete from public.join_requests
  where room_id = p_room_id and session_id = p_session_id;

  if exists (
    select 1 from public.join_requests
    where room_id = p_room_id and status = 'pending' and expires_at > now()
    offset 49
  ) then
    return jsonb_build_object('ok', false, 'error_code', 'too_many_requests', 'message', 'This group currently has too many pending requests.');
  end if;

  insert into public.join_requests (
    room_id, session_id, nick, note, is_public_join, requester_pubkey, token_hash, status, expires_at
  )
  values (
    p_room_id, p_session_id, v_nick, v_note, v_is_public_join,
    case when v_is_public_join then p_requester_pubkey else null end,
    p_token_hash, 'pending', now() + interval '24 hours'
  )
  returning * into v_req;

  return jsonb_build_object(
    'ok', true,
    'auto_approved', false,
    'request', jsonb_build_object(
      'id', v_req.id,
      'room_id', v_req.room_id,
      'session_id', v_req.session_id,
      'nick', v_req.nick,
      'note', v_req.note,
      'is_public_join', v_req.is_public_join,
      'status', v_req.status,
      'created_at', v_req.created_at,
      'expires_at', v_req.expires_at
    ),
    'room', public._sessiz_room_json(v_room, false)
  );
end;
$$;

-- 5. Verify rotated password for an existing member
create or replace function public.sessiz_verify_room_password(
  p_room_id text,
  p_token text,
  p_password_verifier text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_room public.rooms%rowtype;
begin
  if not public._sessiz_is_admin(p_room_id, coalesce(p_token, ''))
     and public._sessiz_member_session(p_room_id, coalesce(p_token, '')) is null then
    raise exception 'Access denied';
  end if;

  select * into v_room from public.rooms where id = p_room_id;
  if not found or v_room.password_verifier <> p_password_verifier then
    raise exception 'Incorrect password';
  end if;

  return public._sessiz_room_json(v_room, false);
end;
$$;

-- 6. Requester checks own join request status
create or replace function public.sessiz_check_join_request(
  p_room_id text,
  p_request_id uuid,
  p_member_token text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_req public.join_requests%rowtype;
begin
  if p_member_token is null or char_length(p_member_token) < 16 then
    return null;
  end if;

  select * into v_req
  from public.join_requests
  where id = p_request_id
    and room_id = p_room_id
    and token_hash = public._sessiz_sha256_hex(p_member_token)
    and expires_at > now();

  if not found then
    return null;
  end if;

  return jsonb_build_object(
    'id', v_req.id,
    'room_id', v_req.room_id,
    'session_id', v_req.session_id,
    'nick', v_req.nick,
    'note', v_req.note,
    'is_public_join', v_req.is_public_join,
    'encrypted_room_key', v_req.encrypted_room_key,
    'key_wrap_iv', v_req.key_wrap_iv,
    'approver_pubkey', v_req.approver_pubkey,
    'status', v_req.status,
    'created_at', v_req.created_at,
    'expires_at', v_req.expires_at
  );
end;
$$;

-- 7. Admin: list pending join requests
create or replace function public.sessiz_list_pending_requests(
  p_room_id text,
  p_admin_token text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if not public._sessiz_is_admin(p_room_id, coalesce(p_admin_token, '')) then
    raise exception 'Only group admins can view pending requests';
  end if;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', r.id,
        'room_id', r.room_id,
        'session_id', r.session_id,
        'nick', r.nick,
        'note', r.note,
        'is_public_join', r.is_public_join,
        'requester_pubkey', r.requester_pubkey,
        'status', r.status,
        'created_at', r.created_at,
        'expires_at', r.expires_at
      ) order by r.created_at asc
    )
    from public.join_requests r
    where r.room_id = p_room_id
      and r.status = 'pending'
      and r.expires_at > now()
  ), '[]'::jsonb);
end;
$$;

-- 8. Admin: approve or reject a join request (re-checks unique nick)
create or replace function public.sessiz_decide_join_request(
  p_room_id text,
  p_request_id uuid,
  p_decision text,
  p_admin_token text,
  p_encrypted_room_key text default null,
  p_key_wrap_iv text default null,
  p_approver_pubkey text default null
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_req public.join_requests%rowtype;
  v_member_count integer := 0;
begin
  if p_decision not in ('approved', 'rejected') then
    raise exception 'Invalid decision parameter';
  end if;

  if not public._sessiz_is_admin(p_room_id, coalesce(p_admin_token, '')) then
    raise exception 'Only group admins can approve requests';
  end if;

  select * into v_req from public.join_requests where id = p_request_id and room_id = p_room_id;
  if not found then
    return false;
  end if;

  if p_decision = 'approved' then
    if v_req.is_public_join and (
      p_encrypted_room_key is null or btrim(p_encrypted_room_key) = ''
      or p_key_wrap_iv is null or btrim(p_key_wrap_iv) = ''
      or p_approver_pubkey is null or btrim(p_approver_pubkey) = ''
    ) then
      raise exception 'Encrypted room key envelope is required to approve a public join request';
    end if;

    select count(*) into v_member_count from public.members where room_id = p_room_id;
    if v_member_count >= 100 then
      raise exception 'Group member limit (100) reached';
    end if;

    if exists (
      select 1 from public.members
      where room_id = p_room_id
        and session_id <> v_req.session_id
        and lower(btrim(nick)) = lower(btrim(v_req.nick))
    ) then
      update public.join_requests set status = 'rejected' where id = p_request_id;
      raise exception 'Nickname is already taken by an active member';
    end if;

    update public.join_requests set
      status = 'approved',
      encrypted_room_key = case when v_req.is_public_join then p_encrypted_room_key else encrypted_room_key end,
      key_wrap_iv = case when v_req.is_public_join then p_key_wrap_iv else key_wrap_iv end,
      approver_pubkey = case when v_req.is_public_join then p_approver_pubkey else approver_pubkey end
    where id = p_request_id;

    insert into public.members (room_id, session_id, nick, role, token_hash)
    values (p_room_id, v_req.session_id, v_req.nick, 'member', v_req.token_hash)
    on conflict (room_id, session_id) do update
      set nick = excluded.nick,
          token_hash = excluded.token_hash;
  else
    update public.join_requests set status = 'rejected' where id = p_request_id;
  end if;

  return true;
end;
$$;

-- 9. List members
create or replace function public.sessiz_list_members(
  p_room_id text,
  p_token text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_owner_id text;
begin
  if not public._sessiz_is_admin(p_room_id, coalesce(p_token, ''))
     and public._sessiz_member_session(p_room_id, coalesce(p_token, '')) is null then
    raise exception 'Access denied';
  end if;

  select admin_session_id into v_owner_id from public.rooms where id = p_room_id;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'session_id', m.session_id,
        'nick', m.nick,
        'role', m.role,
        'is_owner', (m.session_id = v_owner_id),
        'muted_until', case when m.muted_until is not null and m.muted_until > now() then m.muted_until else null end,
        'joined_at', m.joined_at
      ) order by m.joined_at asc
    )
    from public.members m
    where m.room_id = p_room_id
  ), '[]'::jsonb);
end;
$$;

-- 10. Admin: promote or demote member role
create or replace function public.sessiz_set_member_role(
  p_room_id text,
  p_session_id text,
  p_role text,
  p_admin_token text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_room public.rooms%rowtype;
  v_target public.members%rowtype;
  v_actor_session text;
begin
  if p_role not in ('admin', 'member') then
    raise exception 'Invalid role';
  end if;

  select * into v_room from public.rooms where id = p_room_id;
  if not found or not public._sessiz_is_admin(p_room_id, coalesce(p_admin_token, '')) then
    raise exception 'Only group admins can change member roles';
  end if;

  if v_room.admin_session_id = p_session_id then
    raise exception 'The group founder role cannot be changed';
  end if;

  select * into v_target from public.members where room_id = p_room_id and session_id = p_session_id;
  if not found then
    raise exception 'Member not found';
  end if;

  v_actor_session := public._sessiz_member_session(p_room_id, coalesce(p_admin_token, ''));
  if p_role = 'member' and v_target.role = 'admin'
     and not public._sessiz_is_owner(p_room_id, coalesce(p_admin_token, ''))
     and v_actor_session <> p_session_id then
    raise exception 'Only the group founder can demote another admin';
  end if;

  update public.members set role = p_role
  where room_id = p_room_id and session_id = p_session_id
  returning * into v_target;

  return jsonb_build_object(
    'session_id', v_target.session_id,
    'nick', v_target.nick,
    'role', v_target.role,
    'is_owner', (v_target.session_id = v_room.admin_session_id),
    'muted_until', case when v_target.muted_until is not null and v_target.muted_until > now() then v_target.muted_until else null end,
    'joined_at', v_target.joined_at
  );
end;
$$;

-- 11. Admin: mute or unmute a member temporarily
create or replace function public.sessiz_mute_member(
  p_room_id text,
  p_session_id text,
  p_minutes integer,
  p_admin_token text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_room public.rooms%rowtype;
  v_target public.members%rowtype;
  v_until timestamptz;
begin
  select * into v_room from public.rooms where id = p_room_id;
  if not found or not public._sessiz_is_admin(p_room_id, coalesce(p_admin_token, '')) then
    raise exception 'Only group admins can mute members';
  end if;

  if v_room.admin_session_id = p_session_id then
    raise exception 'The group founder cannot be muted';
  end if;

  if p_minutes is null or p_minutes <= 0 then
    v_until := null;
  else
    v_until := now() + make_interval(mins => least(1440, greatest(1, p_minutes)));
  end if;

  update public.members set muted_until = v_until
  where room_id = p_room_id and session_id = p_session_id
  returning * into v_target;

  if not found then
    raise exception 'Member not found';
  end if;

  return jsonb_build_object(
    'session_id', v_target.session_id,
    'nick', v_target.nick,
    'role', v_target.role,
    'is_owner', (v_target.session_id = v_room.admin_session_id),
    'muted_until', case when v_target.muted_until is not null and v_target.muted_until > now() then v_target.muted_until else null end,
    'joined_at', v_target.joined_at
  );
end;
$$;

-- 12. Admin: remove member from group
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
  v_target_role text;
begin
  select * into v_room from public.rooms where id = p_room_id;
  if not found or not public._sessiz_is_admin(p_room_id, coalesce(p_admin_token, '')) then
    raise exception 'Only group admins can remove members';
  end if;
  if v_room.admin_session_id = p_session_id then
    raise exception 'The group founder cannot be removed';
  end if;

  select role into v_target_role from public.members where room_id = p_room_id and session_id = p_session_id;
  if v_target_role = 'admin' and not public._sessiz_is_owner(p_room_id, coalesce(p_admin_token, '')) then
    raise exception 'Only the group founder can remove another admin';
  end if;

  delete from public.members where room_id = p_room_id and session_id = p_session_id;
  return true;
end;
$$;

-- 13. Admin: update room settings
create or replace function public.sessiz_update_room_settings(
  p_room_id text,
  p_admin_token text,
  p_max_file_mb integer default null,
  p_allow_files boolean default null,
  p_allow_joins boolean default null,
  p_slow_mode_seconds integer default null,
  p_max_msgs_per_window integer default null,
  p_title_ciphertext text default null,
  p_title_iv text default null,
  p_is_public boolean default null,
  p_require_approval boolean default null,
  p_public_key_envelope text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_room public.rooms%rowtype;
  v_next_public boolean;
  v_next_approval boolean;
  v_next_envelope text;
begin
  if not public._sessiz_is_admin(p_room_id, coalesce(p_admin_token, '')) then
    raise exception 'Only group admins can update settings';
  end if;

  select * into v_room from public.rooms where id = p_room_id;
  if not found then
    raise exception 'Group not found';
  end if;

  v_next_public := coalesce(p_is_public, v_room.is_public);
  v_next_approval := coalesce(p_require_approval, v_room.require_approval);
  if v_next_public and not v_next_approval then
    if p_public_key_envelope is not null and char_length(p_public_key_envelope) >= 20 and char_length(p_public_key_envelope) <= 2048 then
      v_next_envelope := p_public_key_envelope;
    elsif v_room.public_key_envelope is not null then
      v_next_envelope := v_room.public_key_envelope;
    else
      raise exception 'Public instant-join room key envelope is required';
    end if;
  else
    v_next_envelope := null;
  end if;

  update public.rooms set
    max_file_mb = case when p_max_file_mb is not null then least(100, greatest(1, p_max_file_mb)) else max_file_mb end,
    allow_files = coalesce(p_allow_files, allow_files),
    allow_joins = coalesce(p_allow_joins, allow_joins),
    is_public = v_next_public,
    require_approval = v_next_approval,
    public_key_envelope = v_next_envelope,
    slow_mode_seconds = case when p_slow_mode_seconds is not null then least(60, greatest(0, p_slow_mode_seconds)) else slow_mode_seconds end,
    max_msgs_per_window = case when p_max_msgs_per_window is not null then least(20, greatest(2, p_max_msgs_per_window)) else max_msgs_per_window end,
    title_ciphertext = coalesce(nullif(p_title_ciphertext, ''), title_ciphertext),
    title_iv = coalesce(nullif(p_title_iv, ''), title_iv)
  where id = p_room_id
  returning * into v_room;

  return public._sessiz_room_json(v_room, false);
end;
$$;

-- 14. Admin: rotate room password
create or replace function public.sessiz_rotate_password(
  p_room_id text,
  p_admin_token text,
  p_salt text,
  p_password_verifier text,
  p_title_ciphertext text,
  p_title_iv text,
  p_clear_messages boolean default false,
  p_public_key_envelope text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, storage
as $$
declare
  v_room public.rooms%rowtype;
begin
  if not public._sessiz_is_admin(p_room_id, coalesce(p_admin_token, '')) then
    raise exception 'Only group admins can change the password';
  end if;

  if p_password_verifier !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid password verifier format';
  end if;

  update public.rooms set
    salt = p_salt,
    password_verifier = p_password_verifier,
    title_ciphertext = p_title_ciphertext,
    title_iv = p_title_iv,
    public_key_envelope = case
      when is_public and not require_approval and p_public_key_envelope is not null and char_length(p_public_key_envelope) between 20 and 2048
        then p_public_key_envelope
      else null
    end,
    password_version = password_version + 1
  where id = p_room_id
  returning * into v_room;

  if not found then
    raise exception 'Group not found';
  end if;

  delete from public.join_attempts where room_id = p_room_id;

  if coalesce(p_clear_messages, false) then
    begin
      delete from storage.objects
      where bucket_id = 'sessiz-files'
        and name in (select storage_path from public.encrypted_files where room_id = p_room_id);
    exception when others then null;
    end;
    delete from public.messages where room_id = p_room_id;
    delete from public.encrypted_files where room_id = p_room_id;
  end if;

  return public._sessiz_room_json(v_room, false);
end;
$$;

-- 15. Admin: clear all messages and files in room
create or replace function public.sessiz_clear_messages(
  p_room_id text,
  p_admin_token text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, storage
as $$
declare
  v_msg_count integer := 0;
  v_file_count integer := 0;
begin
  if not public._sessiz_is_admin(p_room_id, coalesce(p_admin_token, '')) then
    raise exception 'Only group admins can clear messages';
  end if;

  delete from public.messages where room_id = p_room_id;
  get diagnostics v_msg_count = row_count;

  begin
    delete from storage.objects
    where bucket_id = 'sessiz-files'
      and name in (select storage_path from public.encrypted_files where room_id = p_room_id);
  exception when others then null;
  end;

  delete from public.encrypted_files where room_id = p_room_id;
  get diagnostics v_file_count = row_count;

  return jsonb_build_object(
    'deleted_messages', v_msg_count,
    'deleted_files', v_file_count
  );
end;
$$;

-- 16. Admin: reset failed password lockouts
create or replace function public.sessiz_reset_lockouts(
  p_room_id text,
  p_admin_token text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_cleared integer := 0;
begin
  if not public._sessiz_is_admin(p_room_id, coalesce(p_admin_token, '')) then
    raise exception 'Only group admins can reset lockouts';
  end if;

  delete from public.join_attempts where room_id = p_room_id;
  get diagnostics v_cleared = row_count;

  return jsonb_build_object('cleared', v_cleared);
end;
$$;

-- 17. Read encrypted messages (newest page first; p_before = oldest created_at already loaded)
create or replace function public.sessiz_list_messages(
  p_room_id text,
  p_token text,
  p_limit integer default 50,
  p_before timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_limit integer := least(100, greatest(1, coalesce(p_limit, 50)));
begin
  if not public._sessiz_is_admin(p_room_id, coalesce(p_token, ''))
     and public._sessiz_member_session(p_room_id, coalesce(p_token, '')) is null then
    raise exception 'Access denied';
  end if;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', m.id,
        'room_id', m.room_id,
        'sender_session_id', m.sender_session_id,
        'message_type', m.message_type,
        'ciphertext', m.ciphertext,
        'iv', m.iv,
        'file_id', m.file_id,
        'created_at', m.created_at,
        'expires_at', m.expires_at
      ) order by m.created_at asc
    )
    from (
      select *
      from public.messages
      where room_id = p_room_id
        and created_at < coalesce(p_before, 'infinity'::timestamptz)
        and expires_at > now()
      order by created_at desc
      limit v_limit
    ) m
  ), '[]'::jsonb);
end;
$$;

-- 18. Send encrypted message (anti-flood, slow-mode, mute, server-derived sender_session_id)
create or replace function public.sessiz_send_message(
  p_room_id text,
  p_member_token text,
  p_message_type text,
  p_ciphertext text,
  p_iv text,
  p_file_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_room public.rooms%rowtype;
  v_member public.members%rowtype;
  v_last_at timestamptz;
  v_recent_count integer := 0;
  v_wait_secs integer := 0;
  v_burst_limit integer := 6;
  v_msg public.messages%rowtype;
begin
  select * into v_member from public.members
  where room_id = p_room_id
    and token_hash = public._sessiz_sha256_hex(coalesce(p_member_token, ''))
  limit 1;

  if not found then
    raise exception 'Admin approval is required to send messages';
  end if;

  select * into v_room from public.rooms where id = p_room_id;
  if not found then
    raise exception 'Group not found';
  end if;

  -- Check manual mute
  if v_member.muted_until is not null and v_member.muted_until > now() then
    v_wait_secs := greatest(1, ceil(extract(epoch from (v_member.muted_until - now())))::integer);
    raise exception 'WAIT_%S: You are muted for % seconds.', v_wait_secs, v_wait_secs;
  end if;

  -- Slow mode (members only)
  if v_member.role <> 'admin' and v_room.slow_mode_seconds > 0 then
    select max(created_at) into v_last_at
    from public.messages
    where room_id = p_room_id and sender_session_id = v_member.session_id;

    if v_last_at is not null and v_last_at > now() - make_interval(secs => v_room.slow_mode_seconds) then
      v_wait_secs := greatest(1, ceil(extract(epoch from ((v_last_at + make_interval(secs => v_room.slow_mode_seconds)) - now())))::integer);
      raise exception 'WAIT_%S: Slow mode active. Wait % seconds.', v_wait_secs, v_wait_secs;
    end if;
  end if;

  -- Anti-flood burst limit (10-second sliding window)
  select count(*) into v_recent_count
  from public.messages
  where room_id = p_room_id
    and sender_session_id = v_member.session_id
    and created_at > now() - interval '10 seconds';

  v_burst_limit := case when v_member.role = 'admin' then greatest(15, v_room.max_msgs_per_window * 2) else v_room.max_msgs_per_window end;
  if v_recent_count >= v_burst_limit then
    raise exception 'WAIT_10S: Too many messages sent at once. Anti-flood cooldown active.';
  end if;

  if p_message_type not in ('text', 'file') then
    raise exception 'Invalid message type';
  end if;

  if p_file_id is not null and not exists (
    select 1 from public.encrypted_files
    where id = p_file_id and room_id = p_room_id and expires_at > now()
  ) then
    raise exception 'This file does not belong to the group or has expired';
  end if;

  insert into public.messages (
    room_id, sender_session_id, message_type, ciphertext, iv, file_id, expires_at
  )
  values (
    p_room_id, v_member.session_id, p_message_type, p_ciphertext, p_iv, p_file_id, now() + interval '24 hours'
  )
  returning * into v_msg;

  return jsonb_build_object(
    'id', v_msg.id,
    'room_id', v_msg.room_id,
    'sender_session_id', v_msg.sender_session_id,
    'message_type', v_msg.message_type,
    'ciphertext', v_msg.ciphertext,
    'iv', v_msg.iv,
    'file_id', v_msg.file_id,
    'created_at', v_msg.created_at,
    'expires_at', v_msg.expires_at
  );
end;
$$;

-- 19. Delete message (author or admin)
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
  v_msg public.messages%rowtype;
  v_storage_path text;
begin
  v_token_hash := public._sessiz_sha256_hex(coalesce(p_token, ''));
  select * into v_msg from public.messages where id = p_message_id and room_id = p_room_id;

  if not found then
    return false;
  end if;

  if not public._sessiz_is_admin(p_room_id, coalesce(p_token, '')) and not exists (
    select 1 from public.members
    where room_id = p_room_id
      and session_id = v_msg.sender_session_id
      and token_hash = v_token_hash
  ) then
    raise exception 'You can only delete your own messages unless you are an admin';
  end if;

  if v_msg.file_id is not null then
    select storage_path into v_storage_path from public.encrypted_files where id = v_msg.file_id;
    if v_storage_path is not null then
      begin
        delete from storage.objects where bucket_id = 'sessiz-files' and name = v_storage_path;
      exception when others then null;
      end;
    end if;
    delete from public.encrypted_files where id = v_msg.file_id;
  end if;

  delete from public.messages where id = p_message_id;
  return true;
end;
$$;

-- 20. Register encrypted file metadata (enforces room max_file_mb & allow_files)
create or replace function public.sessiz_register_file(
  p_room_id text,
  p_member_token text,
  p_storage_path text,
  p_iv text,
  p_meta_ciphertext text,
  p_meta_iv text,
  p_size_bytes integer
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_room public.rooms%rowtype;
  v_member public.members%rowtype;
  v_file_count integer := 0;
  v_max_bytes integer;
  v_file public.encrypted_files%rowtype;
begin
  select * into v_member from public.members
  where room_id = p_room_id
    and token_hash = public._sessiz_sha256_hex(coalesce(p_member_token, ''))
  limit 1;

  if not found then
    raise exception 'Admin approval is required to send files';
  end if;

  if v_member.muted_until is not null and v_member.muted_until > now() then
    raise exception 'You are muted and cannot upload files right now';
  end if;

  select * into v_room from public.rooms where id = p_room_id;
  if not found or not v_room.allow_files then
    raise exception 'File uploads are disabled by the group admin';
  end if;

  v_max_bytes := least(104857600, v_room.max_file_mb * 1048576);
  if p_storage_path is null or left(p_storage_path, char_length(p_room_id) + 1) <> (p_room_id || '/') then
    raise exception 'File path does not match the group';
  end if;
  if p_size_bytes is null or p_size_bytes <= 0 or p_size_bytes > v_max_bytes then
    raise exception 'File size exceeds the group limit (max % MB)', v_room.max_file_mb;
  end if;

  select count(*) into v_file_count
  from public.encrypted_files
  where room_id = p_room_id and expires_at > now();

  if v_file_count >= 100 then
    raise exception 'Active file limit (100) reached for this group';
  end if;

  insert into public.encrypted_files (
    room_id, storage_path, iv, meta_ciphertext, meta_iv, size_bytes, expires_at
  )
  values (
    p_room_id, p_storage_path, p_iv, p_meta_ciphertext, p_meta_iv, p_size_bytes, now() + interval '24 hours'
  )
  returning * into v_file;

  return jsonb_build_object(
    'id', v_file.id,
    'expires_at', v_file.expires_at
  );
end;
$$;

-- 21. Read encrypted file metadata
create or replace function public.sessiz_get_file_meta(
  p_room_id text,
  p_file_id uuid,
  p_token text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_file public.encrypted_files%rowtype;
begin
  if not public._sessiz_is_admin(p_room_id, coalesce(p_token, ''))
     and public._sessiz_member_session(p_room_id, coalesce(p_token, '')) is null then
    raise exception 'Access denied';
  end if;

  select * into v_file
  from public.encrypted_files
  where id = p_file_id
    and room_id = p_room_id
    and expires_at > now();

  if not found then
    return null;
  end if;

  return jsonb_build_object(
    'storage_path', v_file.storage_path,
    'iv', v_file.iv,
    'meta_ciphertext', v_file.meta_ciphertext,
    'meta_iv', v_file.meta_iv
  );
end;
$$;

-- 22. Owner: permanently delete group
create or replace function public.sessiz_destroy_room(
  p_room_id text,
  p_admin_token text
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions, storage
as $$
begin
  if not public._sessiz_is_owner(p_room_id, coalesce(p_admin_token, '')) then
    raise exception 'Only the group founder can permanently delete this group';
  end if;

  begin
    delete from storage.objects
    where bucket_id = 'sessiz-files'
      and name in (select storage_path from public.encrypted_files where room_id = p_room_id);
  exception when others then null;
  end;

  delete from public.rooms where id = p_room_id;
  return true;
end;
$$;

-- 23. Auto-purge expired items after 24 hours (server only, run by pg_cron)
-- Each run removes at most 10 x 500 rows per table. A function is a single
-- transaction, so this cap (not the loop) is what keeps locks short.
create or replace function public.sessiz_purge_expired()
returns jsonb
language plpgsql
security definer
set search_path = public, storage
as $$
declare
  c_batch constant integer := 500;
  c_max_batches constant integer := 10;
  v_rows integer := 0;
  v_msg_count integer := 0;
  v_file_count integer := 0;
  v_req_count integer := 0;
  v_file_ids uuid[];
begin
  for i in 1..c_max_batches loop
    delete from public.messages
    where ctid = any (array(
      select ctid from public.messages
      where expires_at <= now()
      order by expires_at
      limit c_batch
      for update skip locked
    ));
    get diagnostics v_rows = row_count;
    v_msg_count := v_msg_count + v_rows;
    exit when v_rows < c_batch;
  end loop;

  for i in 1..c_max_batches loop
    v_file_ids := array(
      select id from public.encrypted_files
      where expires_at <= now()
      order by expires_at
      limit c_batch
      for update skip locked
    );
    exit when cardinality(v_file_ids) = 0;

    -- NOTE: current Supabase projects reject direct DELETE on storage tables,
    -- so this does nothing there. Files must be removed via the Storage API.
    begin
      delete from storage.objects
      where bucket_id = 'sessiz-files'
        and name in (select storage_path from public.encrypted_files where id = any (v_file_ids));
    exception when others then null;
    end;

    delete from public.encrypted_files where id = any (v_file_ids);
    get diagnostics v_rows = row_count;
    v_file_count := v_file_count + v_rows;
    exit when v_rows < c_batch;
  end loop;

  for i in 1..c_max_batches loop
    delete from public.join_requests
    where ctid = any (array(
      select ctid from public.join_requests
      where expires_at <= now()
      order by expires_at
      limit c_batch
      for update skip locked
    ));
    get diagnostics v_rows = row_count;
    v_req_count := v_req_count + v_rows;
    exit when v_rows < c_batch;
  end loop;

  for i in 1..c_max_batches loop
    delete from public.join_attempts
    where ctid = any (array(
      select ctid from public.join_attempts
      where (locked_until is not null and locked_until <= now())
         or (locked_until is null and updated_at <= now() - interval '15 minutes')
      limit c_batch
      for update skip locked
    ));
    get diagnostics v_rows = row_count;
    exit when v_rows < c_batch;
  end loop;

  return jsonb_build_object(
    'deleted_messages', v_msg_count,
    'deleted_files', v_file_count,
    'deleted_requests', v_req_count
  );
end;
$$;

-- 24. Member: leave group voluntarily (frees nickname & transfers ownership if founder leaves)
create or replace function public.sessiz_leave_room(
  p_room_id text,
  p_member_token text
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_room public.rooms%rowtype;
  v_member public.members%rowtype;
  v_successor public.members%rowtype;
begin
  select * into v_room from public.rooms where id = p_room_id for update;
  if not found then
    return true;
  end if;

  select * into v_member from public.members
  where room_id = p_room_id
    and token_hash = public._sessiz_sha256_hex(coalesce(p_member_token, ''))
  limit 1;

  if not found then
    raise exception 'Member session not found';
  end if;

  delete from public.members
  where room_id = p_room_id and session_id = v_member.session_id;

  delete from public.join_requests
  where room_id = p_room_id and session_id = v_member.session_id;

  if v_room.admin_session_id = v_member.session_id then
    select * into v_successor
    from public.members
    where room_id = p_room_id
    order by (case when role = 'admin' then 0 else 1 end) asc, joined_at asc
    limit 1;

    if found then
      update public.members set role = 'admin'
      where room_id = p_room_id and session_id = v_successor.session_id;

      update public.rooms set
        admin_session_id = v_successor.session_id,
        admin_token_hash = v_successor.token_hash
      where id = p_room_id;
    end if;
  end if;

  return true;
end;
$$;

-- 25. Requester: cancel own pending join request
create or replace function public.sessiz_cancel_join_request(
  p_room_id text,
  p_request_id uuid,
  p_member_token text
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if p_member_token is null or char_length(p_member_token) < 16 then
    return false;
  end if;

  delete from public.join_requests
  where id = p_request_id
    and room_id = p_room_id
    and token_hash = public._sessiz_sha256_hex(p_member_token);

  return true;
end;
$$;

-- Permissions (RPC functions only)
drop function if exists public.sessiz_create_room(text, text, text, text, text, text, text, text, text);
drop function if exists public.sessiz_create_room(text, text, text, text, text, text, text, text, text, boolean);
drop function if exists public.sessiz_submit_join_request(text, text, text, text, text);
drop function if exists public.sessiz_submit_join_request(text, text, text, text, text, text);
drop function if exists public.sessiz_decide_join_request(text, uuid, text, text);
drop function if exists public.sessiz_update_room_settings(text, text, integer, boolean, boolean, integer, integer, text, text);
drop function if exists public.sessiz_update_room_settings(text, text, integer, boolean, boolean, integer, integer, text, text, boolean);
drop function if exists public.sessiz_rotate_password(text, text, text, text, text, text, boolean);
drop function if exists public.sessiz_list_messages(text, text);
grant execute on function public.sessiz_lookup_room(text) to anon, authenticated;
grant execute on function public.sessiz_get_room_state(text, text) to anon, authenticated;
grant execute on function public.sessiz_create_room(text, text, text, text, text, text, text, text, text, boolean, boolean, text) to anon, authenticated;
grant execute on function public.sessiz_submit_join_request(text, text, text, text, text, text, text, text) to anon, authenticated;
grant execute on function public.sessiz_verify_room_password(text, text, text) to anon, authenticated;
grant execute on function public.sessiz_check_join_request(text, uuid, text) to anon, authenticated;
grant execute on function public.sessiz_cancel_join_request(text, uuid, text) to anon, authenticated;
grant execute on function public.sessiz_list_pending_requests(text, text) to anon, authenticated;
grant execute on function public.sessiz_decide_join_request(text, uuid, text, text, text, text, text) to anon, authenticated;
grant execute on function public.sessiz_list_members(text, text) to anon, authenticated;
grant execute on function public.sessiz_set_member_role(text, text, text, text) to anon, authenticated;
grant execute on function public.sessiz_mute_member(text, text, integer, text) to anon, authenticated;
grant execute on function public.sessiz_remove_member(text, text, text) to anon, authenticated;
grant execute on function public.sessiz_leave_room(text, text) to anon, authenticated;
grant execute on function public.sessiz_update_room_settings(text, text, integer, boolean, boolean, integer, integer, text, text, boolean, boolean, text) to anon, authenticated;
grant execute on function public.sessiz_rotate_password(text, text, text, text, text, text, boolean, text) to anon, authenticated;
grant execute on function public.sessiz_clear_messages(text, text) to anon, authenticated;
grant execute on function public.sessiz_reset_lockouts(text, text) to anon, authenticated;
grant execute on function public.sessiz_list_messages(text, text, integer, timestamptz) to anon, authenticated;
grant execute on function public.sessiz_send_message(text, text, text, text, text, uuid) to anon, authenticated;
grant execute on function public.sessiz_delete_message(text, uuid, text) to anon, authenticated;
grant execute on function public.sessiz_register_file(text, text, text, text, text, text, integer) to anon, authenticated;
grant execute on function public.sessiz_get_file_meta(text, uuid, text) to anon, authenticated;
grant execute on function public.sessiz_destroy_room(text, text) to anon, authenticated;
-- Clients must not run the purge. PUBLIC has EXECUTE by default, so revoke it too.
revoke execute on function public.sessiz_purge_expired() from public, anon, authenticated;

-- pg_cron automatic cleanup
do $$
begin
  create extension if not exists pg_cron;
  perform cron.unschedule('sessiz-24h-purge')
  where exists (select 1 from cron.job where jobname = 'sessiz-24h-purge');

  perform cron.schedule(
    'sessiz-24h-purge',
    '* * * * *',
    'select public.sessiz_purge_expired();'
  );

  -- pg_cron keeps a log row per run; trim it daily
  perform cron.schedule(
    'sessiz-cron-log-trim',
    '17 3 * * *',
    $job$delete from cron.job_run_details where end_time < now() - interval '3 days';$job$
  );
exception
  when others then
    raise notice 'Could not enable pg_cron (%). Enable pg_cron in Dashboard -> Database -> Extensions and re-run this block.', sqlerrm;
end;
$$;

-- Storage Bucket for Encrypted Files (100 MB limit, DELETE disabled)
-- Note: Supabase Free tier caps single Storage objects at 50 MB; Pro+ supports up to 100 MB+.
insert into storage.buckets (id, name, public, file_size_limit)
values ('sessiz-files', 'sessiz-files', false, 104857600)
on conflict (id) do update
  set public = false,
      file_size_limit = 104857600;

drop policy if exists "sessiz_files_insert" on storage.objects;
create policy "sessiz_files_insert" on storage.objects
  for insert to anon, authenticated
  with check (
    bucket_id = 'sessiz-files'
    and name ~ '^[0-9]{10}/[0-9a-f]{32,64}\.bin$'
  );

drop policy if exists "sessiz_files_select" on storage.objects;
create policy "sessiz_files_select" on storage.objects
  for select to anon, authenticated
  using (
    bucket_id = 'sessiz-files'
    and name ~ '^[0-9]{10}/[0-9a-f]{32,64}\.bin$'
  );

drop policy if exists "sessiz_files_delete" on storage.objects;
