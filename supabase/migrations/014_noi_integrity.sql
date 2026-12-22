-- The web and email pipeline stage on a new, unnumbered parser row.
-- Publish once, under a lock per tenant + notice. Never cascade-delete an old case.
create or replace function public.finish_noi_import(
  tenant uuid, incoming uuid, notice text, original uuid, expected_items integer, evidence_pages integer[]
) returns text language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v violations%rowtype;
  prior violations%rowtype;
  canonical text := upper(trim(notice));
  saved_pages integer[];
begin
  if coalesce(canonical,'')='' or incoming=original or expected_items is null or expected_items < 1
    or evidence_pages is null then return 'incomplete'; end if;
  perform pg_advisory_xact_lock(hashtextextended(tenant::text||':'||canonical,0));
  select * into v from violations where id=incoming and org_id=tenant for update;
  if not found then return 'incomplete'; end if;
  if v.parse_status='completed' and v.notice_id=canonical then return 'completed'; end if;
  if v.parse_status is distinct from 'processing' or v.status is distinct from 'PARSING'
    or v.notice_id is not null then return 'incomplete'; end if;
  if (select count(*) from violation_items where org_id=tenant and violation_id=incoming) <> expected_items
    or (select count(distinct item_number) from violation_items where org_id=tenant and violation_id=incoming
        and item_number between 1 and expected_items) <> expected_items then return 'incomplete'; end if;
  select coalesce(array_agg(page_number order by page_number),'{}') into saved_pages
    from photos where org_id=tenant and violation_id=incoming and photo_type='INSPECTOR';
  if saved_pages <> array(select distinct unnest(evidence_pages) order by 1) or exists (
    select 1 from photos p where p.violation_id=incoming and p.photo_type='INSPECTOR'
    and (p.storage_path is distinct from v.pdf_storage_path or p.page_number is null or p.page_number < 1 or
         (p.violation_item_id is not null and not exists (
           select 1 from violation_items i where i.violation_id=incoming and i.id=p.violation_item_id and i.org_id=tenant)))
  ) then return 'incomplete'; end if;

  if exists (select 1 from violations where org_id=tenant and upper(trim(notice_id))=canonical
    and id<>incoming and id is distinct from original) then return 'duplicate'; end if;
  if original is not null then
    select * into prior from violations where org_id=tenant and id=original
      and upper(trim(notice_id))=canonical for update;
    if not found or prior.status is distinct from 'PARSED' or prior.parse_status is distinct from 'completed'
      or prior.assigned_to is not null or nullif(trim(prior.notes),'') is not null
      or exists (select 1 from work_orders where violation_id=original)
      or exists (select 1 from submissions where violation_id=original)
      or exists (select 1 from photos where violation_id=original and photo_type<>'INSPECTOR')
      or exists (select 1 from photos where violation_id=incoming and violation_item_id is null)
      or exists (select 1 from violation_items i where i.violation_id=original and
         (i.status is distinct from 'open' or not exists (select 1 from violation_items j where j.violation_id=incoming
          and j.item_number=i.item_number and j.violation_code=i.violation_code)))
      or (select count(*) from photos where violation_id=original and photo_type='INSPECTOR')>cardinality(saved_pages)
      or (prior.abatement_deadline is not null and v.abatement_deadline is null)
      then return 'protected'; end if;
    update violations set status='CLOSED',parse_status='duplicate',notice_id=null,
      parse_metadata=coalesce(parse_metadata,'{}') || jsonb_build_object('archived_notice',canonical,'replaced_by',incoming)
      where id=original and org_id=tenant;
    insert into audit_log(org_id,table_name,record_id,action,old_values,new_values)
      values (tenant,'violations',incoming,'NOI_REPLACED',jsonb_build_object('previous_id',original,'notice_id',canonical),
        jsonb_build_object('replacement_id',incoming,'items',expected_items,'pages',saved_pages));
  end if;

  update violations set notice_id=canonical,status='PARSED',parse_status='completed'
    where id=incoming and org_id=tenant;
  return 'completed';
end $$;
revoke all on function public.finish_noi_import(uuid,uuid,text,uuid,integer,integer[]) from public, anon, authenticated;
grant execute on function public.finish_noi_import(uuid,uuid,text,uuid,integer,integer[]) to service_role;
