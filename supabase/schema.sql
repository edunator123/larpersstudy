-- On the Hook: database schema.
-- Run this once in a Supabase project (SQL editor), then create a board with
-- the snippet in the README.
--
-- Nobody reads or writes the tables directly: row level security is on with no
-- policies. The app only calls the oth_* functions at the bottom, and those
-- need a board's private invite code (to read or join) or a member's private
-- token (to change anything).

create table public.oth_groups (
  id uuid primary key default gen_random_uuid(),
  code_hash text not null unique,
  name text not null default 'On the Hook',
  owner_id uuid,
  created_at timestamptz not null default now()
);
create table public.oth_members (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.oth_groups(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 24),
  token_hash text not null unique,
  joined_at timestamptz not null default now()
);
create index oth_members_group on public.oth_members(group_id);
create table public.oth_goals (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.oth_groups(id) on delete cascade,
  owner_id uuid not null references public.oth_members(id) on delete cascade,
  horizon text not null check (horizon in ('week','day','hour')),
  week text not null check (week ~ '^w-\d{4}-\d{2}-\d{2}$'),
  period text not null check (period ~ '^[wd]-\d{4}-\d{2}-\d{2}$'),
  hour smallint check (hour between 0 and 23),
  text text not null check (char_length(text) between 1 and 200),
  done boolean not null default false,
  done_at timestamptz,
  created_at timestamptz not null default now(),
  check ((horizon = 'hour') = (hour is not null))
);
create index oth_goals_group_week on public.oth_goals(group_id, week);
create index oth_goals_owner on public.oth_goals(owner_id);
create table public.oth_reacts (
  goal_id uuid not null references public.oth_goals(id) on delete cascade,
  member_id uuid not null references public.oth_members(id) on delete cascade,
  kind text not null check (kind in ('nudge','props')),
  created_at timestamptz not null default now(),
  primary key (goal_id, member_id)
);
create index oth_reacts_member on public.oth_reacts(member_id);
create table public.oth_checkins (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.oth_groups(id) on delete cascade,
  member_id uuid not null references public.oth_members(id) on delete cascade,
  week text not null check (week ~ '^w-\d{4}-\d{2}-\d{2}$'),
  text text not null check (char_length(text) between 1 and 500),
  created_at timestamptz not null default now()
);
create index oth_checkins_group_week on public.oth_checkins(group_id, week);
create index oth_checkins_member on public.oth_checkins(member_id);

alter table public.oth_groups enable row level security;
alter table public.oth_members enable row level security;
alter table public.oth_goals enable row level security;
alter table public.oth_reacts enable row level security;
alter table public.oth_checkins enable row level security;
revoke all on public.oth_groups, public.oth_members, public.oth_goals, public.oth_reacts, public.oth_checkins from anon, authenticated;

-- Internal helpers -----------------------------------------------------------

create function public.oth_hash(t text) returns text
language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(t, 'UTF8')), 'hex')
$$;

create function public.oth_ms(t timestamptz) returns bigint
language sql immutable set search_path = '' as $$
  select floor(extract(epoch from t) * 1000)::bigint
$$;

create function public.oth_me(p_token text) returns public.oth_members
language plpgsql stable security definer set search_path = '' as $$
declare m public.oth_members;
begin
  if p_token is null or char_length(p_token) < 32 then raise exception 'not_member'; end if;
  select * into m from public.oth_members where token_hash = public.oth_hash(p_token);
  if not found then raise exception 'not_member'; end if;
  return m;
end $$;

-- Tells every open copy of the board to refresh. Never blocks a save.
create function public.oth_ping(p_group uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform realtime.send(jsonb_build_object('at', public.oth_ms(now())), 'changed', 'oth:' || p_group::text, false);
exception when others then
  null;
end $$;

-- Public API -----------------------------------------------------------------

create function public.oth_board(p_code text, p_week text, p_token text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare g public.oth_groups; me uuid;
begin
  select * into g from public.oth_groups where code_hash = public.oth_hash(coalesce(p_code, ''));
  if not found then raise exception 'bad_code'; end if;
  if p_token is not null then
    select id into me from public.oth_members where token_hash = public.oth_hash(p_token) and group_id = g.id;
  end if;
  return jsonb_build_object(
    'group', jsonb_build_object('id', g.id, 'name', g.name, 'owner', g.owner_id),
    'me', me,
    'members', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'joinedAt', public.oth_ms(m.joined_at)) order by m.joined_at)
      from public.oth_members m where m.group_id = g.id), '[]'::jsonb),
    'goals', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'owner', x.owner_id, 'horizon', x.horizon, 'week', x.week, 'period', x.period,
        'hour', x.hour, 'text', x.text, 'done', x.done, 'createdAt', public.oth_ms(x.created_at)) order by x.created_at)
      from public.oth_goals x where x.group_id = g.id and x.week = p_week), '[]'::jsonb),
    'reacts', coalesce((select jsonb_agg(jsonb_build_object('goal', r.goal_id, 'from', r.member_id, 'kind', r.kind) order by r.created_at)
      from public.oth_reacts r join public.oth_goals x on x.id = r.goal_id where x.group_id = g.id and x.week = p_week), '[]'::jsonb),
    'checkins', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'from', c.member_id, 'text', c.text, 'at', public.oth_ms(c.created_at)) order by c.created_at desc)
      from (select * from public.oth_checkins where group_id = g.id and week = p_week order by created_at desc limit 60) c), '[]'::jsonb)
  );
end $$;

create function public.oth_join(p_code text, p_name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare g public.oth_groups; nm text; tok text; mid uuid;
begin
  select * into g from public.oth_groups where code_hash = public.oth_hash(coalesce(p_code, '')) for update;
  if not found then raise exception 'bad_code'; end if;
  nm := left(btrim(coalesce(p_name, '')), 24);
  if nm = '' then raise exception 'bad_name'; end if;
  if (select count(*) from public.oth_members where group_id = g.id) >= 30 then raise exception 'board_full'; end if;
  tok := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into public.oth_members (group_id, name, token_hash) values (g.id, nm, public.oth_hash(tok)) returning id into mid;
  if g.owner_id is null then update public.oth_groups set owner_id = mid where id = g.id; end if;
  perform public.oth_ping(g.id);
  return jsonb_build_object('memberId', mid, 'token', tok);
end $$;

create function public.oth_rename(p_token text, p_name text) returns void
language plpgsql security definer set search_path = '' as $$
declare m public.oth_members; nm text;
begin
  m := public.oth_me(p_token);
  nm := left(btrim(coalesce(p_name, '')), 24);
  if nm = '' then raise exception 'bad_name'; end if;
  update public.oth_members set name = nm where id = m.id;
  perform public.oth_ping(m.group_id);
end $$;

-- A member can remove themselves; the board's owner (first to join) can remove anyone.
create function public.oth_remove_member(p_token text, p_member uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare m public.oth_members; g public.oth_groups;
begin
  m := public.oth_me(p_token);
  select * into g from public.oth_groups where id = m.group_id for update;
  if p_member <> m.id and g.owner_id is distinct from m.id then raise exception 'forbidden'; end if;
  delete from public.oth_members where id = p_member and group_id = g.id;
  if g.owner_id = p_member then
    update public.oth_groups set owner_id = (select id from public.oth_members where group_id = g.id order by joined_at limit 1) where id = g.id;
  end if;
  perform public.oth_ping(g.id);
end $$;

create function public.oth_add_goal(p_token text, p_horizon text, p_week text, p_period text, p_hour int, p_text text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare m public.oth_members; tx text; gid uuid;
begin
  m := public.oth_me(p_token);
  tx := left(btrim(coalesce(p_text, '')), 200);
  if tx = '' then raise exception 'bad_text'; end if;
  if (select count(*) from public.oth_goals where owner_id = m.id and week = p_week) >= 300 then raise exception 'too_many'; end if;
  insert into public.oth_goals (group_id, owner_id, horizon, week, period, hour, text)
    values (m.group_id, m.id, p_horizon, p_week, p_period, case when p_horizon = 'hour' then p_hour end, tx) returning id into gid;
  perform public.oth_ping(m.group_id);
  return gid;
end $$;

create function public.oth_set_done(p_token text, p_goal uuid, p_done boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare m public.oth_members;
begin
  m := public.oth_me(p_token);
  update public.oth_goals set done = coalesce(p_done, false), done_at = case when p_done then now() end where id = p_goal and owner_id = m.id;
  if not found then raise exception 'forbidden'; end if;
  perform public.oth_ping(m.group_id);
end $$;

create function public.oth_delete_goal(p_token text, p_goal uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare m public.oth_members;
begin
  m := public.oth_me(p_token);
  delete from public.oth_goals where id = p_goal and owner_id = m.id;
  if not found then raise exception 'forbidden'; end if;
  perform public.oth_ping(m.group_id);
end $$;

-- Toggles your nudge (or props) on a friend's goal.
create function public.oth_react(p_token text, p_goal uuid, p_kind text) returns void
language plpgsql security definer set search_path = '' as $$
declare m public.oth_members;
begin
  m := public.oth_me(p_token);
  if not exists (select 1 from public.oth_goals where id = p_goal and group_id = m.group_id and owner_id <> m.id) then raise exception 'forbidden'; end if;
  delete from public.oth_reacts where goal_id = p_goal and member_id = m.id;
  if not found then
    insert into public.oth_reacts (goal_id, member_id, kind) values (p_goal, m.id, p_kind);
  end if;
  perform public.oth_ping(m.group_id);
end $$;

create function public.oth_checkin(p_token text, p_week text, p_text text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare m public.oth_members; tx text; cid uuid;
begin
  m := public.oth_me(p_token);
  tx := left(btrim(coalesce(p_text, '')), 500);
  if tx = '' then raise exception 'bad_text'; end if;
  if (select count(*) from public.oth_checkins where member_id = m.id and week = p_week) >= 100 then raise exception 'too_many'; end if;
  insert into public.oth_checkins (group_id, member_id, week, text) values (m.group_id, m.id, p_week, tx) returning id into cid;
  perform public.oth_ping(m.group_id);
  return cid;
end $$;

create function public.oth_delete_checkin(p_token text, p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare m public.oth_members;
begin
  m := public.oth_me(p_token);
  delete from public.oth_checkins where id = p_id and member_id = m.id;
  if not found then raise exception 'forbidden'; end if;
  perform public.oth_ping(m.group_id);
end $$;

-- Only the public API is callable from the app.
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function
  public.oth_board(text, text, text),
  public.oth_join(text, text),
  public.oth_rename(text, text),
  public.oth_remove_member(text, uuid),
  public.oth_add_goal(text, text, text, text, int, text),
  public.oth_set_done(text, uuid, boolean),
  public.oth_delete_goal(text, uuid),
  public.oth_react(text, uuid, text),
  public.oth_checkin(text, text, text),
  public.oth_delete_checkin(text, uuid)
to anon, authenticated;
