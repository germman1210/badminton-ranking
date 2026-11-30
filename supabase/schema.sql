-- =====================================================================
-- 羽球排名：Supabase 資料庫結構
--
-- 使用方式：Supabase 後台 → SQL Editor → New query → 貼上整份 → Run
-- 重複執行是安全的：不會刪除資料，只會更新函式與權限規則。
--
-- 身分（profiles.role）：
--   member   一般成員：只能登錄自己有參加的比賽；當天可刪除自己登錄的比賽
--   editor   可修改資料：可新增/修改/刪除任何比賽與選手
--   admin    管理員：editor 的全部權限 + 設定別人的身分、上傳備份、清空資料
--   disabled 停權：只能看，不能做任何修改
--
-- 設定管理員：先用 App 註冊你的帳號，再執行（Email 換成你的）：
--   update public.profiles set role = 'admin' where email = 'you@example.com';
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. 比分格式檢查：1～3 局，每局 {a, b} 為 0～99 的整數且不能平手
-- ---------------------------------------------------------------------
create or replace function public.valid_games(g jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when jsonb_typeof(g) is distinct from 'array' then false
    when jsonb_array_length(g) not between 1 and 3 then false
    else not exists (
      select 1
      from jsonb_array_elements(g) as e(game)
      where jsonb_typeof(e.game) <> 'object'
         or jsonb_typeof(e.game -> 'a') is distinct from 'number'
         or jsonb_typeof(e.game -> 'b') is distinct from 'number'
         or (e.game ->> 'a') !~ '^[0-9]{1,2}$'
         or (e.game ->> 'b') !~ '^[0-9]{1,2}$'
         or (e.game ->> 'a') = (e.game ->> 'b')
    )
  end;
$$;


-- ---------------------------------------------------------------------
-- 2. 資料表
-- ---------------------------------------------------------------------

-- 選手
create table if not exists public.players (
  id          bigint generated always as identity primary key,
  name        text not null check (char_length(btrim(name)) between 1 and 20),
  archived    boolean not null default false,
  created_at  timestamptz not null default now(),
  created_by  uuid references auth.users (id) on delete set null
);
create unique index if not exists players_name_unique on public.players (lower(btrim(name)));

-- 帳號資料：每個登入帳號一筆，綁定一位選手
create table if not exists public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  email       text,
  player_id   bigint unique references public.players (id) on delete set null,
  role        text not null default 'member'
              check (role in ('member', 'editor', 'admin', 'disabled')),
  created_at  timestamptz not null default now()
);

-- 比賽（單打）
create table if not exists public.matches (
  id          bigint generated always as identity primary key,
  played_on   date not null,
  player_a    bigint not null references public.players (id) on delete restrict,
  player_b    bigint not null references public.players (id) on delete restrict,
  games       jsonb not null check (public.valid_games(games)),
  note        text not null default '' check (char_length(note) <= 200),
  created_by  uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_by  uuid references auth.users (id) on delete set null,
  updated_at  timestamptz,
  constraint matches_different_players check (player_a <> player_b)
);
create index if not exists matches_played_on_idx on public.matches (played_on, id);
create index if not exists matches_player_a_idx on public.matches (player_a);
create index if not exists matches_player_b_idx on public.matches (player_b);


-- ---------------------------------------------------------------------
-- 3. 目前登入者的身分（給權限規則使用）
-- ---------------------------------------------------------------------
create or replace function public.my_role()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select p.role from public.profiles p where p.id = auth.uid()), 'anon');
$$;

create or replace function public.my_player_id()
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select p.player_id from public.profiles p where p.id = auth.uid();
$$;

create or replace function public.is_editor()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.my_role() in ('editor', 'admin');
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.my_role() = 'admin';
$$;


-- ---------------------------------------------------------------------
-- 4. 自動處理：註冊時建立帳號資料；寫入時記錄是誰、什麼時候
-- ---------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email) values (new.id, new.email)
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 補上執行這份檔案之前就已經註冊的帳號
insert into public.profiles (id, email)
select u.id, u.email from auth.users u
on conflict (id) do nothing;

create or replace function public.stamp_player()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    new.created_at := now();
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;
  new.name := btrim(new.name);
  return new;
end;
$$;

drop trigger if exists stamp_player on public.players;
create trigger stamp_player
  before insert or update on public.players
  for each row execute function public.stamp_player();

-- 登錄者與登錄時間由資料庫決定，App 無法偽造（「當天可刪除」靠這個判斷）
create or replace function public.stamp_match()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    new.created_at := now();
    new.updated_by := null;
    new.updated_at := null;
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
    new.updated_by := auth.uid();
    new.updated_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists stamp_match on public.matches;
create trigger stamp_match
  before insert or update on public.matches
  for each row execute function public.stamp_match();


-- ---------------------------------------------------------------------
-- 5. 權限規則（Row Level Security）
-- ---------------------------------------------------------------------
alter table public.players  enable row level security;
alter table public.profiles enable row level security;
alter table public.matches  enable row level security;

-- 選手：任何人都能看；可修改資料的人才能新增、修改、刪除
drop policy if exists players_select on public.players;
create policy players_select on public.players
  for select to anon, authenticated
  using (true);

drop policy if exists players_insert on public.players;
create policy players_insert on public.players
  for insert to authenticated
  with check ((select public.is_editor()));

drop policy if exists players_update on public.players;
create policy players_update on public.players
  for update to authenticated
  using ((select public.is_editor()))
  with check ((select public.is_editor()));

drop policy if exists players_delete on public.players;
create policy players_delete on public.players
  for delete to authenticated
  using ((select public.is_editor()));

-- 帳號資料：只能看自己的；管理員可以看全部。修改只能透過下方的函式。
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles
  for select to authenticated
  using (id = (select auth.uid()) or (select public.is_admin()));

-- 比賽：任何人都能看
drop policy if exists matches_select on public.matches;
create policy matches_select on public.matches
  for select to anon, authenticated
  using (true);

-- 登錄：可修改資料的人可登錄任何比賽；一般成員只能登錄自己有參加的比賽
drop policy if exists matches_insert on public.matches;
create policy matches_insert on public.matches
  for insert to authenticated
  with check (
    (select public.is_editor())
    or (
      (select public.my_role()) = 'member'
      and (select public.my_player_id()) in (player_a, player_b)
    )
  );

-- 修改：只有可修改資料的人
drop policy if exists matches_update on public.matches;
create policy matches_update on public.matches
  for update to authenticated
  using ((select public.is_editor()))
  with check ((select public.is_editor()));

-- 刪除：可修改資料的人；或一般成員刪除自己當天（台灣時間）登錄的比賽
drop policy if exists matches_delete on public.matches;
create policy matches_delete on public.matches
  for delete to authenticated
  using (
    (select public.is_editor())
    or (
      (select public.my_role()) = 'member'
      and created_by = (select auth.uid())
      and (created_at at time zone 'Asia/Taipei')::date = (now() at time zone 'Asia/Taipei')::date
    )
  );


-- ---------------------------------------------------------------------
-- 6. App 呼叫的函式
-- ---------------------------------------------------------------------

-- 註冊時可以選的選手：沒有封存、也還沒有被其他帳號綁定
create or replace function public.claimable_players()
returns table (id bigint, name text)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.name
  from public.players p
  where not p.archived
    and not exists (select 1 from public.profiles pr where pr.player_id = p.id)
  order by p.name;
$$;

-- 把自己的帳號綁定到一位現有選手
create or replace function public.claim_player(p_player_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text := public.my_role();
begin
  if v_role = 'anon' then raise exception '請先登入'; end if;
  if v_role = 'disabled' then raise exception '這個帳號已被停權'; end if;
  if public.my_player_id() is not null then raise exception '你的帳號已經綁定選手了'; end if;
  if not exists (select 1 from public.players where id = p_player_id and not archived) then
    raise exception '找不到這位選手';
  end if;
  if exists (select 1 from public.profiles where player_id = p_player_id) then
    raise exception '這位選手已經被其他帳號綁定';
  end if;
  update public.profiles set player_id = p_player_id where id = auth.uid();
end;
$$;

-- 建立新選手並綁定到自己的帳號
create or replace function public.create_my_player(p_name text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text := public.my_role();
  v_name text := btrim(coalesce(p_name, ''));
  v_id   bigint;
begin
  if v_role = 'anon' then raise exception '請先登入'; end if;
  if v_role = 'disabled' then raise exception '這個帳號已被停權'; end if;
  if public.my_player_id() is not null then raise exception '你的帳號已經綁定選手了'; end if;
  if char_length(v_name) not between 1 and 20 then raise exception '名字要 1～20 個字'; end if;
  if exists (select 1 from public.players where lower(btrim(name)) = lower(v_name)) then
    raise exception '已經有叫「%」的選手，請改選這位選手或換個名字', v_name;
  end if;
  insert into public.players (name) values (v_name) returning id into v_id;
  update public.profiles set player_id = v_id where id = auth.uid();
  return v_id;
end;
$$;

-- 管理員：設定別人的身分（一般成員 / 可修改資料 / 停權）
create or replace function public.admin_set_role(p_user uuid, p_role text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then raise exception '只有管理員可以設定權限'; end if;
  if p_role not in ('member', 'editor', 'disabled') then raise exception '不支援的身分：%', p_role; end if;
  if p_user = auth.uid() then raise exception '不能修改自己的身分'; end if;
  if exists (select 1 from public.profiles where id = p_user and role = 'admin') then
    raise exception '不能在 App 裡修改其他管理員的身分';
  end if;
  update public.profiles set role = p_role where id = p_user;
  if not found then raise exception '找不到這個帳號'; end if;
end;
$$;

-- 管理員：修改帳號綁定的選手（p_player_id 為 null 表示解除綁定）
create or replace function public.admin_set_player(p_user uuid, p_player_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then raise exception '只有管理員可以修改綁定'; end if;
  if p_player_id is not null then
    if not exists (select 1 from public.players where id = p_player_id) then
      raise exception '找不到這位選手';
    end if;
    if exists (select 1 from public.profiles where player_id = p_player_id and id <> p_user) then
      raise exception '這位選手已經被其他帳號綁定';
    end if;
  end if;
  update public.profiles set player_id = p_player_id where id = p_user;
  if not found then raise exception '找不到這個帳號'; end if;
end;
$$;

-- 管理員：上傳備份（合併）。同名選手視為同一人；完全相同的比賽不會重複新增。
create or replace function public.import_backup(payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  p jsonb;
  m jsonb;
  id_map jsonb := '{}'::jsonb;
  v_id bigint;
  v_a bigint;
  v_b bigint;
  added_players int := 0;
  added_matches int := 0;
  skipped int := 0;
begin
  if not public.is_admin() then raise exception '只有管理員可以上傳備份'; end if;
  if coalesce(jsonb_typeof(payload -> 'players'), '') <> 'array'
     or coalesce(jsonb_typeof(payload -> 'matches'), '') <> 'array' then
    raise exception '備份格式不正確';
  end if;

  for p in select value from jsonb_array_elements(payload -> 'players') loop
    select pl.id into v_id from public.players pl where lower(btrim(pl.name)) = lower(btrim(p ->> 'name'));
    if v_id is null then
      insert into public.players (name, archived)
      values (btrim(p ->> 'name'), coalesce((p ->> 'archived')::boolean, false))
      returning id into v_id;
      added_players := added_players + 1;
    end if;
    id_map := id_map || jsonb_build_object(p ->> 'id', v_id);
  end loop;

  -- 依日期、原編號的順序新增，讓同一天的比賽維持原本的先後
  for m in
    select value from jsonb_array_elements(payload -> 'matches')
    order by value ->> 'date', (value ->> 'id')::bigint
  loop
    v_a := (id_map ->> (m ->> 'playerA'))::bigint;
    v_b := (id_map ->> (m ->> 'playerB'))::bigint;
    if v_a is null or v_b is null then
      raise exception '比賽 % 的選手不在備份裡', m ->> 'id';
    end if;
    if exists (
      select 1 from public.matches x
      where x.played_on = (m ->> 'date')::date
        and x.player_a = v_a and x.player_b = v_b
        and x.games = m -> 'games'
    ) then
      skipped := skipped + 1;
    else
      insert into public.matches (played_on, player_a, player_b, games, note)
      values ((m ->> 'date')::date, v_a, v_b, m -> 'games', coalesce(m ->> 'note', ''));
      added_matches := added_matches + 1;
    end if;
  end loop;

  return jsonb_build_object('players', added_players, 'matches', added_matches, 'skipped', skipped);
end;
$$;

-- 管理員：清空所有選手與比賽（帳號保留，但會解除綁定）
create or replace function public.clear_all_data()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then raise exception '只有管理員可以清空資料'; end if;
  delete from public.matches where true;
  update public.profiles set player_id = null where player_id is not null;
  delete from public.players where true;
end;
$$;


-- ---------------------------------------------------------------------
-- 7. 存取權限
-- ---------------------------------------------------------------------
grant usage on schema public to anon, authenticated;

grant select on public.players, public.matches to anon, authenticated;
grant insert, update, delete on public.players, public.matches to authenticated;
revoke insert, update, delete, truncate on public.players, public.matches from anon;

grant select on public.profiles to authenticated;
revoke insert, update, delete, truncate on public.profiles from anon, authenticated;
revoke all on public.profiles from anon;

revoke execute on function
  public.claim_player(bigint),
  public.create_my_player(text),
  public.admin_set_role(uuid, text),
  public.admin_set_player(uuid, bigint),
  public.import_backup(jsonb),
  public.clear_all_data()
from public, anon;

grant execute on function
  public.claim_player(bigint),
  public.create_my_player(text),
  public.admin_set_role(uuid, text),
  public.admin_set_player(uuid, bigint),
  public.import_backup(jsonb),
  public.clear_all_data()
to authenticated;

grant execute on function public.claimable_players() to anon, authenticated;
