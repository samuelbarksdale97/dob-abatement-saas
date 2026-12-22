-- Local disposable Postgres only. No real notice data. Each test rolls back.
begin;
do $test$
declare
  org uuid := gen_random_uuid();
  old_id uuid := gen_random_uuid();
  new_id uuid := gen_random_uuid();
  repair uuid := gen_random_uuid();
  retained uuid := gen_random_uuid();
  a uuid := gen_random_uuid();
  b uuid := gen_random_uuid();
begin
  insert into organizations(id,name,slug) values (org,'Test',org::text);
  insert into violations(id,org_id,notice_id,status,parse_status,source,pdf_storage_path)
    values (old_id,org,'TEST-1','PARSED','completed','parser','old.pdf'),
           (new_id,org,null,'PARSING','processing','parser','new.pdf');
  insert into violation_items(id,violation_id,org_id,item_number,violation_code)
    values (retained,old_id,org,1,'IPMC 1'),(repair,new_id,org,1,'IPMC 1');
  insert into photos(id,org_id,violation_id,violation_item_id,storage_path,photo_type,status,page_number)
    values (a,org,old_id,retained,'old.pdf','INSPECTOR','APPROVED',1),
           (b,org,new_id,repair,'new.pdf','INSPECTOR','APPROVED',1);
  assert finish_noi_import(org,new_id,'TEST-1',null,1,array[1])='duplicate';
  assert (select parse_status='processing' from violations where id=new_id);
  insert into work_orders(org_id,violation_id) values (org,old_id);
  assert finish_noi_import(org,new_id,'TEST-1',old_id,1,array[1])='protected';
  assert (select notice_id='TEST-1' from violations where id=old_id);
  delete from work_orders where violation_id=old_id;
  assert finish_noi_import(org,new_id,'TEST-1',old_id,1,array[2])='incomplete';
  assert finish_noi_import(org,new_id,'TEST-1',old_id,1,array[1])='completed';
  assert (select count(*)=1 from violations where org_id=org and notice_id='TEST-1');
  assert (select parse_status='duplicate' and notice_id is null from violations where id=old_id);
  assert (select count(*)=2 from photos where org_id=org and violation_item_id is not null);
  assert (select count(*)=1 from audit_log where org_id=org and action='NOI_REPLACED');
  assert finish_noi_import(org,new_id,'TEST-1',old_id,1,array[1])='completed';
  assert (select count(*)=1 from audit_log where org_id=org and action='NOI_REPLACED');
  assert not has_function_privilege('authenticated','finish_noi_import(uuid,uuid,text,uuid,integer,integer[])','execute');
end $test$;
rollback;
