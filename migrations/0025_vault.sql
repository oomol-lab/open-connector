create table vault_secrets (
  scope text not null,
  name text not null,
  ciphertext text not null,
  hint text not null,
  description text,
  created_at text not null,
  updated_at text not null,
  primary key (scope, name)
);

create index idx_vault_secrets_scope_updated on vault_secrets (scope, updated_at desc);

create table vault_upstream_configs (
  scope text primary key,
  provider text not null,
  config_ciphertext text not null,
  label text,
  created_at text not null,
  updated_at text not null
);
