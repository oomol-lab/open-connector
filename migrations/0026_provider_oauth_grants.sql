create table provider_oauth_grants (
  id text primary key not null,
  scope text,
  protocol text not null check (protocol = 'google-workspace-v1'),
  value text,
  status text not null check (status in ('active','reauth_required','revoking','revoke_failed')),
  revision text not null,
  lease_owner text,
  lease_until bigint,
  updated_at text not null,
  check ((value is null) = (status = 'revoke_failed'))
);
alter table connections add column oauth_grant_id text references provider_oauth_grants(id) on delete restrict;
create index connection_oauth_grant on connections(oauth_grant_id);

create trigger cleanup_grant_delete after delete on connections
when old.oauth_grant_id is not null
begin
  delete from provider_oauth_grants where id = old.oauth_grant_id and status <> 'revoking'
    and not exists (select 1 from connections where oauth_grant_id = old.oauth_grant_id);
end;
create trigger cleanup_grant_replace after update of oauth_grant_id on connections
when old.oauth_grant_id is not null and new.oauth_grant_id is not old.oauth_grant_id
begin
  delete from provider_oauth_grants where id = old.oauth_grant_id and status <> 'revoking'
    and not exists (select 1 from connections where oauth_grant_id = old.oauth_grant_id);
end;
