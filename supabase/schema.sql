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
--   3. Join requests verify password_verifier on the server; room lookup never
--      exposes password_verifier or the encrypted title, and 5 consecutive wrong
--      attempts (20 per group) trigger a 15-minute temporary lockout.
--   4. When sending messages, sender_session_id is derived from the verified member
--      row rather than client input (prevents spoofing).
--   5. Per-group limits apply to messages, files, and pending join requests.
--   6. Messages and files are automatically deleted after 24 hours.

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
  created_at timestamptz not null default now()
);

-- 2. Approved members
create table if not exists public.members (
  room_id text not null references public.rooms(id) on delete cascade,
  session_id text not null check (char_length(session_id) between 8 and 80),
  nick text not null check (char_length(nick) between 2 and 24),
  role text not null check (role in ('admin', 'member')),
  token_hash text not null check (token_hash ~ '^[0-9a-f]{64}$'),
  joined_at timestamptz not null default now(),
  primary key (room_id, session_id)
);

-- 3. Join requests (pending admin approval)
create table if not exists public.join_requests (
  id uuid primary key default gen_random_uuid(),
  room_id text not null references public.rooms(id) on delete cascade,
  session_id text not null check (char_length(session_id) between 8 and 80),
  nick text not null check (char_length(nick) between 2 and 24),
  token_hash text not null check (token_hash ~ '^[0-9a-f]{64}$'),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '24 hours')
);

-- 4. Encrypted file metadata (actual encrypted blobs live in private Storage bucket)
create table if not exists public.encrypted_files (
  id uuid primary key default gen_random_uuid(),
  room_id text not null references public.rooms(id) on delete cascade,
  storage_path text not null unique check (char_length(storage_path) between 1 and 256),
  iv text not null check (char_length(iv) between 1 and 256),
  meta_ciphertext text not null check (char_length(meta_ciphertext) between 1 and 8192),
  meta_iv text not null check (char_length(meta_iv) between 1 and 256),
  size_bytes integer not null check (size_bytes > 0 and size_bytes <= 10485760),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '24 hours')
);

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

create index if not exists idx_messages_room_expires on public.messages (room_id, expires_at);
create index if not exists idx_files_room_expires on public.encrypted_files (room_id, expires_at);
create index if not exists idx_join_requests_room_status on public.join_requests (room_id, status);
create index if not exists idx_members_room_token on public.members (room_id, token_hash);

-- 6. Failed password attempts and temporary lockout (brute-force protection)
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

-- Drop any legacy open RLS policies (keep default-deny)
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
  );
$$;

revoke all on function public._sessiz_is_admin(text, text) from public, anon, authenticated;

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

-- ============================================================================
-- Public / Token-Verified RPC Functions
-- ============================================================================

-- 1. Room lookup (omits password_verifier and title to prevent offline brute-force)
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
    'created_at', v_room.created_at
  );
end;
$$;

-- 2. Create a new group (atomic: inserts room + admin member together)
create or replace function public.sessiz_create_room(
  p_id text,
  p_title_ciphertext text,
  p_title_iv text,
  p_salt text,
  p_password_verifier text,
  p_admin_token_hash text,
  p_member_token_hash text,
  p_admin_session_id text,
  p_admin_nick text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_nick text := btrim(coalesce(p_admin_nick, ''));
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

  insert into public.rooms (
    id, title_ciphertext, title_iv, salt, password_verifier, admin_token_hash, admin_session_id
  )
  values (
    p_id, p_title_ciphertext, p_title_iv, p_salt, p_password_verifier, p_admin_token_hash, p_admin_session_id
  )
  returning * into v_room;

  insert into public.members (room_id, session_id, nick, role, token_hash)
  values (p_id, p_admin_session_id, v_nick, 'admin', p_member_token_hash);

  return jsonb_build_object(
    'id', v_room.id,
    'title_ciphertext', v_room.title_ciphertext,
    'title_iv', v_room.title_iv,
    'salt', v_room.salt,
    'password_verifier', v_room.password_verifier,
    'created_at', v_room.created_at
  );
end;
$$;

-- 3. Submit join request (brute-force lockout + server password_verifier verification)
-- Note: Returns JSONB instead of RAISE EXCEPTION so failed-attempt counters are not rolled back.
create or replace function public.sessiz_submit_join_request(
  p_room_id text,
  p_session_id text,
  p_nick text,
  p_token_hash text,
  p_password_verifier text,
  p_client_id text default ''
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
  v_nick text := btrim(coalesce(p_nick, ''));
  v_pending_count integer := 0;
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
  if p_token_hash !~ '^[0-9a-f]{64}$' or p_password_verifier !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'error_code', 'invalid_input', 'message', 'Invalid request data.');
  end if;

  -- Serialize concurrent attempts for the same room so lockout counters cannot be bypassed
  select * into v_room from public.rooms where id = p_room_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error_code', 'not_found', 'message', 'Group not found.');
  end if;

  v_client_scope := 'cli:' || left(public._sessiz_sha256_hex(coalesce(nullif(btrim(p_client_id), ''), 'default')), 24);

  -- Check existing lockouts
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

  -- Wrong password: increment counters and apply 15-minute lockout if threshold reached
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

  -- Valid password: reset this client's failed attempt counter
  delete from public.join_attempts where room_id = p_room_id and scope_key = v_client_scope;

  delete from public.join_requests
  where room_id = p_room_id and (expires_at <= now() or session_id = p_session_id);

  select count(*) into v_pending_count
  from public.join_requests
  where room_id = p_room_id and status = 'pending' and expires_at > now();

  if v_pending_count >= 50 then
    return jsonb_build_object('ok', false, 'error_code', 'too_many_requests', 'message', 'This group currently has too many pending requests.');
  end if;

  insert into public.join_requests (room_id, session_id, nick, token_hash, status, expires_at)
  values (p_room_id, p_session_id, v_nick, p_token_hash, 'pending', now() + interval '24 hours')
  returning * into v_req;

  return jsonb_build_object(
    'ok', true,
    'request', jsonb_build_object(
      'id', v_req.id,
      'room_id', v_req.room_id,
      'session_id', v_req.session_id,
      'nick', v_req.nick,
      'status', v_req.status,
      'created_at', v_req.created_at,
      'expires_at', v_req.expires_at
    ),
    'room', jsonb_build_object(
      'id', v_room.id,
      'title_ciphertext', v_room.title_ciphertext,
      'title_iv', v_room.title_iv,
      'salt', v_room.salt,
      'created_at', v_room.created_at
    )
  );
end;
$$;

-- 4. Requester checks the status of their own join request (with member_token verification)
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
    'status', v_req.status,
    'created_at', v_req.created_at,
    'expires_at', v_req.expires_at
  );
end;
$$;

-- 5. Admin: list pending join requests (never returns token_hash)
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
    raise exception 'Only the group admin can view pending requests';
  end if;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', r.id,
        'room_id', r.room_id,
        'session_id', r.session_id,
        'nick', r.nick,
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

-- 6. Admin: approve or reject a join request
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
  v_req public.join_requests%rowtype;
  v_member_count integer := 0;
begin
  if p_decision not in ('approved', 'rejected') then
    raise exception 'Invalid decision parameter';
  end if;

  if not public._sessiz_is_admin(p_room_id, coalesce(p_admin_token, '')) then
    raise exception 'Only the group admin can approve requests';
  end if;

  select * into v_req from public.join_requests where id = p_request_id and room_id = p_room_id;
  if not found then
    return false;
  end if;

  update public.join_requests set status = p_decision where id = p_request_id;

  if p_decision = 'approved' then
    select count(*) into v_member_count from public.members where room_id = p_room_id;
    if v_member_count >= 100 then
      raise exception 'Group member limit (100) reached';
    end if;

    insert into public.members (room_id, session_id, nick, role, token_hash)
    values (p_room_id, v_req.session_id, v_req.nick, 'member', v_req.token_hash)
    on conflict (room_id, session_id) do update
      set nick = excluded.nick,
          token_hash = excluded.token_hash;
  end if;

  return true;
end;
$$;

-- 7. List members (admin or approved member only)
create or replace function public.sessiz_list_members(
  p_room_id text,
  p_token text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if not public._sessiz_is_admin(p_room_id, coalesce(p_token, ''))
     and public._sessiz_member_session(p_room_id, coalesce(p_token, '')) is null then
    raise exception 'Access denied';
  end if;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'session_id', m.session_id,
        'nick', m.nick,
        'role', m.role,
        'joined_at', m.joined_at
      ) order by m.joined_at asc
    )
    from public.members m
    where m.room_id = p_room_id
  ), '[]'::jsonb);
end;
$$;

-- 8. Admin: remove member from group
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
  if not found or not public._sessiz_is_admin(p_room_id, coalesce(p_admin_token, '')) then
    raise exception 'Only the group admin can remove members';
  end if;
  if v_room.admin_session_id = p_session_id then
    raise exception 'Admin cannot remove themselves';
  end if;

  delete from public.members where room_id = p_room_id and session_id = p_session_id;
  return true;
end;
$$;

-- 9. Read encrypted messages (admin or approved member only)
create or replace function public.sessiz_list_messages(
  p_room_id text,
  p_token text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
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
    from public.messages m
    where m.room_id = p_room_id
      and m.expires_at > now()
  ), '[]'::jsonb);
end;
$$;

-- 10. Send encrypted message (sender_session_id derived server-side from member_token + limit = 500)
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
  v_sender_session_id text;
  v_msg public.messages%rowtype;
begin
  v_sender_session_id := public._sessiz_member_session(p_room_id, coalesce(p_member_token, ''));
  if v_sender_session_id is null then
    raise exception 'Admin approval is required to send messages';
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

  -- Clean up expired messages and keep at most 500 active messages per group
  delete from public.messages where room_id = p_room_id and expires_at <= now();
  delete from public.messages
  where id in (
    select id from public.messages
    where room_id = p_room_id
    order by created_at desc
    offset 499
  );

  insert into public.messages (
    room_id, sender_session_id, message_type, ciphertext, iv, file_id, expires_at
  )
  values (
    p_room_id, v_sender_session_id, p_message_type, p_ciphertext, p_iv, p_file_id, now() + interval '24 hours'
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

-- 11. Delete message (author or admin only)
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
    raise exception 'You can only delete your own messages unless you are the admin';
  end if;

  if v_msg.file_id is not null then
    select storage_path into v_storage_path from public.encrypted_files where id = v_msg.file_id;
    if v_storage_path is not null then
      begin
        delete from storage.objects where bucket_id = 'sessiz-files' and name = v_storage_path;
      exception
        when others then
          null;
      end;
    end if;
    delete from public.encrypted_files where id = v_msg.file_id;
  end if;

  delete from public.messages where id = p_message_id;
  return true;
end;
$$;

-- 12. Register encrypted file metadata (approved member only + limit = 100 files/group)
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
  v_file_count integer := 0;
  v_file public.encrypted_files%rowtype;
begin
  if public._sessiz_member_session(p_room_id, coalesce(p_member_token, '')) is null then
    raise exception 'Admin approval is required to send files';
  end if;
  if p_storage_path is null or left(p_storage_path, char_length(p_room_id) + 1) <> (p_room_id || '/') then
    raise exception 'File path does not match the group';
  end if;
  if p_size_bytes is null or p_size_bytes <= 0 or p_size_bytes > 10485760 then
    raise exception 'File size exceeds the limit (max 10 MB)';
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

-- 13. Read encrypted file metadata (admin or approved member only)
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

-- 14. Admin: permanently delete group
create or replace function public.sessiz_destroy_room(
  p_room_id text,
  p_admin_token text
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if not public._sessiz_is_admin(p_room_id, coalesce(p_admin_token, '')) then
    raise exception 'Only the group admin can delete this group';
  end if;

  begin
    delete from storage.objects
    where bucket_id = 'sessiz-files'
      and name in (select storage_path from public.encrypted_files where room_id = p_room_id);
  exception
    when others then
      null;
  end;

  delete from public.rooms where id = p_room_id;
  return true;
end;
$$;

-- 15. Auto-purge expired items after 24 hours (does not leak storage paths to clients)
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
begin
  delete from public.messages where expires_at <= now();
  get diagnostics v_msg_count = row_count;

  begin
    delete from storage.objects
    where bucket_id = 'sessiz-files'
      and name in (select storage_path from public.encrypted_files where expires_at <= now());
  exception
    when others then
      null;
  end;

  delete from public.encrypted_files where expires_at <= now();
  get diagnostics v_file_count = row_count;

  delete from public.join_requests where expires_at <= now();
  get diagnostics v_req_count = row_count;

  delete from public.join_attempts
  where (locked_until is not null and locked_until <= now())
     or (locked_until is null and updated_at <= now() - interval '15 minutes');

  return jsonb_build_object(
    'deleted_messages', v_msg_count,
    'deleted_files', v_file_count,
    'deleted_requests', v_req_count
  );
end;
$$;

-- Permissions (RPC functions only)
drop function if exists public.sessiz_submit_join_request(text, text, text, text, text);
grant execute on function public.sessiz_lookup_room(text) to anon, authenticated;
grant execute on function public.sessiz_create_room(text, text, text, text, text, text, text, text, text) to anon, authenticated;
grant execute on function public.sessiz_submit_join_request(text, text, text, text, text, text) to anon, authenticated;
grant execute on function public.sessiz_check_join_request(text, uuid, text) to anon, authenticated;
grant execute on function public.sessiz_list_pending_requests(text, text) to anon, authenticated;
grant execute on function public.sessiz_decide_join_request(text, uuid, text, text) to anon, authenticated;
grant execute on function public.sessiz_list_members(text, text) to anon, authenticated;
grant execute on function public.sessiz_remove_member(text, text, text) to anon, authenticated;
grant execute on function public.sessiz_list_messages(text, text) to anon, authenticated;
grant execute on function public.sessiz_send_message(text, text, text, text, text, uuid) to anon, authenticated;
grant execute on function public.sessiz_delete_message(text, uuid, text) to anon, authenticated;
grant execute on function public.sessiz_register_file(text, text, text, text, text, text, integer) to anon, authenticated;
grant execute on function public.sessiz_get_file_meta(text, uuid, text) to anon, authenticated;
grant execute on function public.sessiz_destroy_room(text, text) to anon, authenticated;
grant execute on function public.sessiz_purge_expired() to anon, authenticated;

-- pg_cron automatic cleanup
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
    raise notice 'Could not enable pg_cron (%). Enable pg_cron in Dashboard -> Database -> Extensions and re-run this block.', sqlerrm;
end;
$$;

-- ============================================================================
-- Storage Bucket for Encrypted Files (10 MB limit, DELETE disabled)
-- ============================================================================
insert into storage.buckets (id, name, public, file_size_limit)
values ('sessiz-files', 'sessiz-files', false, 10485760)
on conflict (id) do update
  set public = false,
      file_size_limit = 10485760;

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

-- DELETE is disabled so anonymous users cannot remove other users' files
drop policy if exists "sessiz_files_delete" on storage.objects;
