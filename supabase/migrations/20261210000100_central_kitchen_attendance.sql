begin;

-- Kitchen is a workplace for attendance, while kitchen order access stays system-wide.
insert into public.branches (id, name, active)
values ('central-kitchen', 'Bếp trung tâm', true)
on conflict (id) do update set name = excluded.name, active = true;

select public.seed_default_work_shifts('central-kitchen');

update public.profiles
set branch_id = 'central-kitchen'
where role = 'kitchen' and branch_id is distinct from 'central-kitchen';

create or replace function public.admin_update_profile_role(
  p_profile_id uuid,
  p_role public.app_role
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if (select role from public.profiles where id = auth.uid()) <> 'admin' then
    raise exception 'Chỉ Admin hệ thống được thay đổi phân quyền';
  end if;

  if p_profile_id = auth.uid() and p_role <> 'admin' then
    raise exception 'Bạn không thể tự hạ quyền Admin của chính mình';
  end if;

  update public.profiles
  set role = p_role,
      branch_id = case
        when p_role = 'kitchen' then 'central-kitchen'
        when p_role in ('manager', 'supmt') then null
        else branch_id
      end
  where id = p_profile_id;

  if not found then
    raise exception 'Không tìm thấy hồ sơ nhân viên';
  end if;
end;
$$;

commit;
