alter table vault_secrets add column folder text not null default '';

create index idx_vault_secrets_scope_folder on vault_secrets (scope, folder, name);
