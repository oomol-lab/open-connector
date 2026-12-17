alter table vault_secrets drop constraint vault_secrets_pkey;

alter table vault_secrets add primary key (scope, folder, name);
