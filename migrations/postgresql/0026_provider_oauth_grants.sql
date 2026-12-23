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

create function cleanup_provider_oauth_grant() returns trigger language plpgsql as $$
begin
  delete from provider_oauth_grants where id = old.oauth_grant_id and status <> 'revoking'
    and not exists (select 1 from connections where oauth_grant_id = old.oauth_grant_id);
  return null;
end;
$$;
create trigger cleanup_grant after delete or update of oauth_grant_id on connections
for each row when (old.oauth_grant_id is not null) execute function cleanup_provider_oauth_grant();
