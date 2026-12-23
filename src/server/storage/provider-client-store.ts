import type {
  OAuthClientConfig,
  ProviderClient,
  ProviderClientStore,
} from "../../oauth/oauth-client-config-service.ts";
import type { ISecretCodec } from "../secrets/secret-codec-core.ts";
import type { RequestStatement, RequestTransaction } from "./connection-request-store.ts";

import { OAuthClientConfigError } from "../../oauth/oauth-client-config-service.ts";
import { readString } from "./runtime-sql.ts";

function conflict(): never {
  throw new OAuthClientConfigError(
    "connection_changed",
    "OAuth client is in use or has changed. Reload the client settings.",
  );
}

export class SqlProviderClientStore implements ProviderClientStore {
  private readonly transaction: RequestTransaction;
  private readonly codec: ISecretCodec;
  constructor(transaction: RequestTransaction, codec: ISecretCodec) {
    this.transaction = transaction;
    this.codec = codec;
  }

  async list(id?: string): Promise<ProviderClient[]> {
    const [rows] = await this.transaction([
      {
        sql: "select id,revision,value from provider_oauth_clients" + (id ? " where id=?" : ""),
        values: id ? [id] : [],
      },
    ]);
    return Promise.all(
      rows.map(async (row) => ({
        ...JSON.parse(await this.codec.decode(readString(row, "value"))),
        id: readString(row, "id"),
        revision: readString(row, "revision"),
      })),
    );
  }

  async bind(config: OAuthClientConfig, client: ProviderClient, source?: OAuthClientConfig): Promise<void> {
    const { id, revision, ...data } = client;
    const statements: RequestStatement[] = [];
    const time = new Date().toISOString();
    const next = crypto.randomUUID();
    if (source) {
      // Promote a legacy app only when its encrypted row still matches the configuration we read.
      const [[row]] = await this.transaction([
        {
          sql: "select value from oauth_client_configs where service=? and client_ref is null",
          values: [source.service],
        },
      ]);
      if (!row) conflict();
      const raw = readString(row, "value");
      const saved: OAuthClientConfig = JSON.parse(await this.codec.decode(raw));
      if (
        saved.clientRef ||
        saved.clientId !== source.clientId ||
        saved.clientSecret !== source.clientSecret ||
        saved.redirectUri !== source.redirectUri
      )
        conflict();
      statements.push(
        {
          sql: "insert into provider_oauth_clients(id,revision,value) select ?,?,? where exists(select 1 from oauth_client_configs where service=? and value=?)",
          values: [id, next, await this.codec.encode(JSON.stringify(data)), source.service, raw],
        },
        {
          sql: "update oauth_client_configs set value=?,client_ref=?,updated_at=? where service=? and value=? and exists(select 1 from provider_oauth_clients where id=?)",
          values: [
            await this.codec.encode(JSON.stringify({ ...saved, clientSecret: "", clientRef: id })),
            id,
            time,
            source.service,
            raw,
            id,
          ],
        },
      );
    } else if (!revision) {
      statements.push({
        sql: "insert into provider_oauth_clients(id,revision,value) values(?,?,?)",
        values: [id, next, await this.codec.encode(JSON.stringify(data))],
      });
    } else if (config.clientSecret) {
      statements.push({
        sql: "update provider_oauth_clients set value=?,revision=? where id=? and revision=? and exists(select 1 from oauth_client_configs where service=? and client_ref=?)",
        values: [
          await this.codec.encode(JSON.stringify({ ...data, clientSecret: config.clientSecret })),
          next,
          id,
          revision,
          config.service,
          id,
        ],
      });
    }
    statements.push({
      sql: `insert into oauth_client_configs(service,value,updated_at,client_ref)
        select ?,?,?,id from provider_oauth_clients where id=? and revision=?
        on conflict(service) do update set value=excluded.value,updated_at=excluded.updated_at,client_ref=excluded.client_ref returning service`,
      values: [
        config.service,
        await this.codec.encode(JSON.stringify({ ...config, clientSecret: "", clientRef: id })),
        time,
        id,
        statements.length ? next : revision,
      ],
    });
    const results = await this.transaction(statements);
    if (!results.at(-1)?.length) conflict();
  }

  async delete(id: string): Promise<void> {
    const [[row]] = await this.transaction([
      {
        sql: `delete from provider_oauth_clients where id=?
        and not exists(select 1 from oauth_client_configs where client_ref=?)
        and not exists(select 1 from connections where client_ref=?)
        and not exists(select 1 from provider_oauth_grants where client_ref=?) returning id`,
        values: [id, id, id, id],
      },
    ]);
    if (!row) conflict();
  }
}
