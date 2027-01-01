-- 0052: 옵션 이미지. 코드 이름만으로는 모르는 옵션에 작은 그림을 붙인다. 표 없이 저장소만 쓴다.
-- 경로는 '업체 id/옵션 id'. 앱이 올리기 전에 긴 변 400px JPEG로 줄인다.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('option-images', 'option-images', false, 262144, array['image/jpeg'])
on conflict (id) do update set public = false, file_size_limit = 262144, allowed_mime_types = array['image/jpeg'];

-- 올리기는 가격표를 고칠 수 있는 사람이 자기 업체에 있는 옵션에만(그래서 파일 수가 옵션 수를 넘지 않는다).
create function private.option_image_writable(p_name text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select private.can_edit_pricing() and exists (
    select 1 from public.options o
    where o.tenant_id = private.current_tenant() and p_name = o.tenant_id::text || '/' || o.id::text)
$$;
revoke all on function private.option_image_writable(text) from public, anon, authenticated, service_role;
grant execute on function private.option_image_writable(text) to authenticated;

create policy option_images_select on storage.objects for select to authenticated
  using (bucket_id = 'option-images' and name like (select private.current_tenant())::text || '/%');
create policy option_images_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'option-images' and private.option_image_writable(name));
create policy option_images_update on storage.objects for update to authenticated
  using (bucket_id = 'option-images' and private.option_image_writable(name))
  with check (bucket_id = 'option-images' and private.option_image_writable(name));
-- 지운 옵션의 그림도 지울 수 있어야 해서 옵션이 있는지는 보지 않는다
create policy option_images_delete on storage.objects for delete to authenticated
  using (bucket_id = 'option-images' and (select private.can_edit_pricing())
         and name like (select private.current_tenant())::text || '/%');
