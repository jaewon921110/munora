-- 0006: 초대 감사 행(entity = 'invitation')은 members 권한자에게만 보인다 (invitations_select와 같은 조건)
-- 0001~0005는 수정하지 않는다. 0003의 audit_log_select에 조건 하나만 더한다. 초대 행의 detail에는 이메일과 역할이 있다.

alter policy audit_log_select on public.audit_log
  using (
    tenant_id = (select private.current_tenant())
    and (select private.has_perm('settings'))
    and (entity <> 'invitation' or (select private.has_perm('members')))
  );
