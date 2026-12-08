-- BLACKBOX Quick Share storage (Supabase / PostgreSQL)
-- Run once in the Supabase SQL editor. Safe to re-run.
-- Tables are not readable or writable directly; all access goes through the
-- security-definer functions below, which validate the room code and key.

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.qs_rooms (
  code            text primary key check (code ~ '^[0-9]{6}$'),
  key_hash        text,
  saved           boolean not null default false,
  pad             text not null default '',
  pad_rev         integer not null default 0,
  pad_author      text,
  failed_attempts integer not null default 0,
  locked_until    timestamptz,
  created_at      timestamptz not null default now(),
  last_active     timestamptz not null default now()
);

create table if not exists public.qs_messages (
  id         bigserial primary key,
  code       text not null references public.qs_rooms(code) on delete cascade,
  sender     text not null,
  body       text not null,
  created_at timestamptz not null default now()
);

create index if not exists qs_messages_code_id on public.qs_messages (code, id);

alter table public.qs_rooms enable row level security;
alter table public.qs_messages enable row level security;
revoke all on public.qs_rooms from anon, authenticated;
revoke all on public.qs_messages from anon, authenticated;
-- No RLS policies are created: direct table access is denied.

-- ---------------------------------------------------------------------------
-- Internal helper: validates room existence, expiry, lockout and key.
-- Returns NULL when access is allowed, otherwise an error code.
-- Not callable by API roles.
-- ---------------------------------------------------------------------------
create or replace function public.qs_check(p_code text, p_key text)
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  r public.qs_rooms%rowtype;
begin
  if p_code is null or p_code !~ '^[0-9]{6}$' then
    return 'room_not_found';
  end if;

  select * into r from public.qs_rooms where code = p_code for update;
  if not found then
    return 'room_not_found';
  end if;

  if not r.saved and r.last_active < now() - interval '24 hours' then
    delete from public.qs_rooms where code = p_code;
    return 'room_not_found';
  end if;

  if r.locked_until is not null and r.locked_until > now() then
    return 'room_locked';
  end if;

  if r.key_hash is not null then
    if p_key is null or r.key_hash <> crypt(p_key, r.key_hash) then
      update public.qs_rooms
         set failed_attempts = case when failed_attempts + 1 >= 8 then 0 else failed_attempts + 1 end,
             locked_until    = case when failed_attempts + 1 >= 8 then now() + interval '10 minutes' else locked_until end
       where code = p_code;
      return 'bad_key';
    end if;
  end if;

  update public.qs_rooms
     set failed_attempts = 0,
         last_active = now()
   where code = p_code
     and (failed_attempts <> 0 or last_active < now() - interval '1 minute');

  return null;
end;
$$;

revoke all on function public.qs_check(text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Create a temporary room and return its 6-digit code.
-- Also purges temporary rooms idle for more than 24 hours.
-- ---------------------------------------------------------------------------
create or replace function public.qs_create_room()
returns json
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_code text;
  v_tries integer := 0;
begin
  delete from public.qs_rooms where saved = false and last_active < now() - interval '24 hours';

  loop
    v_code := lpad((floor(random() * 1000000))::integer::text, 6, '0');
    begin
      insert into public.qs_rooms (code) values (v_code);
      exit;
    exception when unique_violation then
      v_tries := v_tries + 1;
      if v_tries > 20 then
        return json_build_object('ok', false, 'error', 'no_free_code');
      end if;
    end;
  end loop;

  return json_build_object('ok', true, 'code', v_code);
end;
$$;

-- ---------------------------------------------------------------------------
-- Read room state: pad (only when its revision changed) and new messages.
-- ---------------------------------------------------------------------------
create or replace function public.qs_get(
  p_code text,
  p_key text default null,
  p_since bigint default 0,
  p_known_rev integer default -1
)
returns json
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  err text;
  r public.qs_rooms%rowtype;
  msgs json;
begin
  err := public.qs_check(p_code, p_key);
  if err is not null then
    return json_build_object('ok', false, 'error', err);
  end if;

  select * into r from public.qs_rooms where code = p_code;

  select coalesce(json_agg(m order by m.id), '[]'::json) into msgs
    from (
      select id, sender, body, created_at
        from public.qs_messages
       where code = p_code and id > p_since
       order by id
       limit 200
    ) m;

  return json_build_object(
    'ok', true,
    'saved', r.saved,
    'has_key', r.key_hash is not null,
    'pad_rev', r.pad_rev,
    'pad_author', r.pad_author,
    'pad', case when r.pad_rev = p_known_rev then null else r.pad end,
    'messages', msgs
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Replace the shared pad text (last writer wins).
-- ---------------------------------------------------------------------------
create or replace function public.qs_set_pad(
  p_code text,
  p_key text,
  p_text text,
  p_author text
)
returns json
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  err text;
  v_rev integer;
begin
  if p_text is null then
    return json_build_object('ok', false, 'error', 'bad_request');
  end if;
  if length(p_text) > 200000 then
    return json_build_object('ok', false, 'error', 'too_large');
  end if;

  err := public.qs_check(p_code, p_key);
  if err is not null then
    return json_build_object('ok', false, 'error', err);
  end if;

  update public.qs_rooms
     set pad = p_text,
         pad_rev = pad_rev + 1,
         pad_author = left(coalesce(nullif(trim(p_author), ''), 'Guest'), 24),
         last_active = now()
   where code = p_code
  returning pad_rev into v_rev;

  return json_build_object('ok', true, 'pad_rev', v_rev);
end;
$$;

-- ---------------------------------------------------------------------------
-- Post a message. Keeps the newest 2000 messages per room.
-- ---------------------------------------------------------------------------
create or replace function public.qs_post(
  p_code text,
  p_key text,
  p_sender text,
  p_body text
)
returns json
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  err text;
  v_id bigint;
begin
  if p_body is null or length(trim(p_body)) = 0 then
    return json_build_object('ok', false, 'error', 'bad_request');
  end if;
  if length(p_body) > 20000 then
    return json_build_object('ok', false, 'error', 'too_large');
  end if;

  err := public.qs_check(p_code, p_key);
  if err is not null then
    return json_build_object('ok', false, 'error', err);
  end if;

  insert into public.qs_messages (code, sender, body)
  values (p_code, left(coalesce(nullif(trim(p_sender), ''), 'Guest'), 24), p_body)
  returning id into v_id;

  delete from public.qs_messages
   where code = p_code
     and id <= coalesce(
       (select id from public.qs_messages where code = p_code order by id desc offset 2000 limit 1),
       0
     );

  update public.qs_rooms set last_active = now() where code = p_code;

  return json_build_object('ok', true, 'id', v_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Save a room permanently and protect it with a key (4 to 64 characters).
-- Can also be used to change the key of a saved room.
-- ---------------------------------------------------------------------------
create or replace function public.qs_save(
  p_code text,
  p_key text,
  p_new_key text
)
returns json
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  err text;
begin
  if p_new_key is null or length(p_new_key) < 4 or length(p_new_key) > 64 then
    return json_build_object('ok', false, 'error', 'key_length');
  end if;

  err := public.qs_check(p_code, p_key);
  if err is not null then
    return json_build_object('ok', false, 'error', err);
  end if;

  update public.qs_rooms
     set key_hash = crypt(p_new_key, gen_salt('bf')),
         saved = true,
         failed_attempts = 0,
         locked_until = null,
         last_active = now()
   where code = p_code;

  return json_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- Delete a room and all of its messages.
-- ---------------------------------------------------------------------------
create or replace function public.qs_delete(
  p_code text,
  p_key text
)
returns json
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  err text;
begin
  err := public.qs_check(p_code, p_key);
  if err is not null then
    return json_build_object('ok', false, 'error', err);
  end if;

  delete from public.qs_rooms where code = p_code;
  return json_build_object('ok', true);
end;
$$;

grant execute on function public.qs_create_room() to anon, authenticated;
grant execute on function public.qs_get(text, text, bigint, integer) to anon, authenticated;
grant execute on function public.qs_set_pad(text, text, text, text) to anon, authenticated;
grant execute on function public.qs_post(text, text, text, text) to anon, authenticated;
grant execute on function public.qs_save(text, text, text) to anon, authenticated;
grant execute on function public.qs_delete(text, text) to anon, authenticated;
