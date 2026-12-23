create table provider_oauth_clients (
  id text primary key not null,
  revision text not null,
  value text not null
);
alter table oauth_client_configs add column client_ref text references provider_oauth_clients(id) on delete restrict;
alter table connections add column client_ref text references provider_oauth_clients(id) on delete restrict;
alter table provider_oauth_grants add column client_ref text references provider_oauth_clients(id) on delete restrict;
