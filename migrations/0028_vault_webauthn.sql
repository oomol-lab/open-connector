create table vault_webauthn_credentials (
  credential_id text primary key,
  public_key_spki text not null,
  algorithm integer not null,
  sign_count integer not null default 0,
  label text not null,
  transports text,
  created_at text not null,
  last_used_at text
);

create table vault_webauthn_challenges (
  challenge text primary key,
  kind text not null,
  expires_at text not null,
  created_at text not null
);

create index idx_vault_webauthn_challenges_expires on vault_webauthn_challenges (expires_at);
