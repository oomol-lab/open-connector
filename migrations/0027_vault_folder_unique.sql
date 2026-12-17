create table vault_secrets_v2 (
  scope text not null,
  folder text not null default '',
  name text not null,
  ciphertext text not null,
  hint text not null,
  description text,
  created_at text not null,
  updated_at text not null,
  primary key (scope, folder, name)
);

insert into vault_secrets_v2 (scope, folder, name, ciphertext, hint, description, created_at, updated_at)
select scope, coalesce(folder, ''), name, ciphertext, hint, description, created_at, updated_at
from vault_secrets;

drop table vault_secrets;

alter table vault_secrets_v2 rename to vault_secrets;

create index idx_vault_secrets_scope_folder on vault_secrets (scope, folder, name);
