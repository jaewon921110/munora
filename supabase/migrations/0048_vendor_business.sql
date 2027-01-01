-- 0048: 거래처 사업자 정보(사업자등록번호·대표자·전화·이메일·주소). 견적서를 보낼 때 쓸 값이다.
-- 모두 빈 글이 기본값이다. 형식 검사는 화면이 하고, 서버는 길이만 지킨다.
-- vendor_save에 p_info(jsonb)를 더한다. null이면 사업자 정보를 건드리지 않아, 6개 인자로 부르는 옛 화면이 값을 지우지 않는다.

alter table private.vendors
  add column biz_no text not null default '',
  add column owner_name text not null default '',
  add column phone text not null default '',
  add column email text not null default '',
  add column address text not null default '',
  add constraint vendors_biz_no_len check (char_length(biz_no) <= 20),
  add constraint vendors_owner_name_len check (char_length(owner_name) <= 30),
  add constraint vendors_phone_len check (char_length(phone) <= 30),
  add constraint vendors_email_len check (char_length(email) <= 254),
  add constraint vendors_address_len check (char_length(address) <= 200);

create or replace function private.vendor_json(v private.vendors) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'id', v.id, 'name', v.name, 'kind', v.kind, 'memo', v.memo, 'active', v.active, 'version', v.version,
    'bizNo', v.biz_no, 'ownerName', v.owner_name, 'phone', v.phone, 'email', v.email, 'address', v.address,
    'payable', coalesce(sum(case e.kind when 'purchase' then e.amount when 'payment' then -e.amount end), 0),
    'receivable', coalesce(sum(case e.kind when 'sale' then e.amount when 'receipt' then -e.amount end), 0))
  from private.ledger_entries e
  where e.tenant_id = v.tenant_id and e.vendor_id = v.id and e.voided_at is null
$$;

drop function public.vendor_save(uuid, integer, text, text, text, boolean);

-- p_version이 null이면 p_id로 만든다(p_active는 무시). 아니면 그 version의 거래처를 고친다.
create function public.vendor_save(p_id uuid, p_version integer, p_name text, p_kind text, p_memo text, p_active boolean,
                                   p_info jsonb default null)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.finance_tenant(true);
  v_name text := btrim(coalesce(p_name, ''));
  v_memo text := btrim(coalesce(p_memo, ''));
  v_biz text := btrim(coalesce(p_info ->> 'bizNo', ''));
  v_owner text := btrim(coalesce(p_info ->> 'ownerName', ''));
  v_phone text := btrim(coalesce(p_info ->> 'phone', ''));
  v_email text := btrim(coalesce(p_info ->> 'email', ''));
  v_address text := btrim(coalesce(p_info ->> 'address', ''));
  v private.vendors%rowtype;
begin
  if p_id is null then
    raise exception 'invalid_input';
  end if;
  -- 재호출은 입력·이름 검사보다 먼저 본다(자기 이름과 겹쳐 실패하지 않게)
  if p_version is null then
    select * into v from private.vendors x where x.tenant_id = v_tenant and x.id = p_id;
    if found then
      if v.name = v_name and v.kind = p_kind and v.memo = v_memo
         and (p_info is null or (v.biz_no, v.owner_name, v.phone, v.email, v.address) = (v_biz, v_owner, v_phone, v_email, v_address)) then
        return p_id;
      end if;
      raise exception 'conflict';
    end if;
  end if;

  if char_length(v_name) not between 1 and 40 or p_kind is null or p_kind not in ('supplier', 'customer', 'both')
     or char_length(v_memo) > 500 or char_length(v_biz) > 20 or char_length(v_owner) > 30
     or char_length(v_phone) > 30 or char_length(v_email) > 254 or char_length(v_address) > 200 then
    raise exception 'invalid_input';
  end if;

  if p_version is null then
    insert into private.vendors (tenant_id, id, name, kind, memo, biz_no, owner_name, phone, email, address)
    values (v_tenant, p_id, v_name, p_kind, v_memo, v_biz, v_owner, v_phone, v_email, v_address)
    on conflict do nothing;
    if not found then
      -- 동시에 두 번 눌렀거나 같은 이름이 있다
      select * into v from private.vendors x where x.tenant_id = v_tenant and x.id = p_id;
      if not found then
        raise exception 'duplicate_name';
      end if;
      if v.name = v_name and v.kind = p_kind and v.memo = v_memo
         and (p_info is null or (v.biz_no, v.owner_name, v.phone, v.email, v.address) = (v_biz, v_owner, v_phone, v_email, v_address)) then
        return p_id;
      end if;
      raise exception 'conflict';
    end if;
  else
    begin
      update private.vendors x set
        name = v_name, kind = p_kind, memo = v_memo, active = coalesce(p_active, x.active),
        biz_no = case when p_info is null then x.biz_no else v_biz end,
        owner_name = case when p_info is null then x.owner_name else v_owner end,
        phone = case when p_info is null then x.phone else v_phone end,
        email = case when p_info is null then x.email else v_email end,
        address = case when p_info is null then x.address else v_address end
      where x.tenant_id = v_tenant and x.id = p_id and x.version = p_version;
    exception when unique_violation then
      raise exception 'duplicate_name';
    end;
    if not found then
      if exists (select 1 from private.vendors x where x.tenant_id = v_tenant and x.id = p_id) then
        raise exception 'conflict';
      end if;
      raise exception 'not_found';
    end if;
  end if;

  perform private.audit(v_tenant, 'vendor.save', 'vendor', p_id::text, '{}'::jsonb);
  return p_id;
end;
$$;

revoke all on function public.vendor_save(uuid, integer, text, text, text, boolean, jsonb)
from public, anon, authenticated, service_role;
grant execute on function public.vendor_save(uuid, integer, text, text, text, boolean, jsonb) to authenticated;
