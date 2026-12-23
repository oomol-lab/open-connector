import type {
  GrantBinding,
  GrantMember,
  GrantReference,
  GrantRenewal,
  OAuthCredential,
  ProviderGrant,
  ProviderGrantStore,
} from "../../oauth/provider-grant.ts";
import type { ISecretCodec } from "../secrets/secret-codec-core.ts";
import type { RequestStatement, RequestTransaction } from "./connection-request-store.ts";

import { ConnectionError } from "../../connection-error.ts";
import { credentialClientRef, readOAuthClientConfigMetadata } from "../../oauth/oauth-client-config-service.ts";
import { lockRetirement, retirementMatches } from "./connection-retirement.ts";
import { readString } from "./runtime-sql.ts";

const bound =
  "exists (select 1 from connections c where c.oauth_grant_id = provider_oauth_grants.id and c.id = ? and c.revision = ? and c.scope is null and c.source = 'local')";

export class SqlProviderGrantStore implements ProviderGrantStore {
  private readonly transaction: RequestTransaction;
  private readonly codec: ISecretCodec;
  readonly now: string;

  constructor(transaction: RequestTransaction, codec: ISecretCodec, postgres: boolean) {
    this.transaction = transaction;
    this.codec = codec;
    this.now = postgres ? "cast(extract(epoch from clock_timestamp()) as bigint)" : "unixepoch()";
  }

  private encodeMember(
    grantId: string,
    credential: OAuthCredential,
    { profile, subject, requestedScopes }: Pick<GrantMember, "profile" | "subject" | "requestedScopes">,
  ) {
    return this.codec.encode(
      JSON.stringify({
        authType: "oauth_grant",
        grantId,
        requestedScopes,
        profile,
        metadata: {
          oauthAuthorizationId: credential.metadata.oauthAuthorizationId,
          providerAccountVerified: true,
          currentAccount: { sub: subject },
        },
      }),
    );
  }

  async renewal(services: string[], name: string): Promise<GrantRenewal | undefined> {
    const [rows] = await this.transaction([
      {
        sql: `select c.id,c.revision,c.service,c.value as member_value,g.id as grant_id,g.revision as grant_revision,g.value,
        (select count(*) from connections where oauth_grant_id=g.id) as total
        from connections c left join provider_oauth_grants g on c.oauth_grant_id=g.id
          and c.source='local' and c.scope is null and g.scope is null and g.status in ('active','reauth_required')
        where c.connection_name=? and c.service in (${services.map(() => "?").join(",")}) order by c.service`,
        values: [name, ...services],
      },
    ]);
    const first = rows[0];
    if (!first) return undefined;
    if (
      !first.grant_id ||
      rows.length !== services.length ||
      Number(first.total) !== services.length ||
      rows.some((row) => row.grant_id !== first.grant_id)
    )
      throw new ConnectionError(
        "connection_changed",
        "Select all and only the members of one shared grant, or use a new connection name.",
      );
    const credential: OAuthCredential = JSON.parse(await this.codec.decode(readString(first, "value")));
    const clientId = credential.metadata.oauthClientId;
    if (typeof clientId !== "string" || !credential.profile.accountId)
      throw new ConnectionError("connection_changed", "Cannot verify the original Google grant.");
    const members = await Promise.all(
      rows.map(async (row) => {
        const reference: GrantReference = JSON.parse(await this.codec.decode(readString(row, "member_value")));
        if (reference.authType !== "oauth_grant" || reference.grantId !== first.grant_id)
          throw new ConnectionError("connection_changed", "Invalid shared OAuth reference.");
        return {
          id: readString(row, "id"),
          revision: readString(row, "revision"),
          service: readString(row, "service"),
          requestedScopes: reference.requestedScopes,
        };
      }),
    );
    return {
      id: readString(first, "grant_id"),
      revision: readString(first, "grant_revision"),
      subject: credential.profile.accountId,
      clientId,
      legacyScopes: members.some((m) => !m.requestedScopes)
        ? readOAuthClientConfigMetadata(services[0]!, credential.metadata)?.requestedScopes
        : undefined,
      members,
    };
  }

  async renew(credential: OAuthCredential, members: GrantMember[], target: GrantRenewal): Promise<string[]> {
    if (credential.profile.accountId !== target.subject || credential.metadata.oauthClientId !== target.clientId)
      throw new ConnectionError("connection_changed", "Reconnect with the original Google account and OAuth client.");
    const revision = crypto.randomUUID();
    const time = new Date().toISOString();
    const bindings = members.map((member) => target.members.find((row) => row.service === member.service)!);
    // Lock members in service order before the grant, matching disconnect's lock order.
    // Gate all member writes on the fresh revision so a failed compare-and-swap writes nothing, including on D1.
    const results = await this.transaction([
      ...target.members.map(({ id }) => ({ sql: "update connections set revision=revision where id=?", values: [id] })),
      {
        sql: `update provider_oauth_grants set value=?,revision=?,updated_at=?,status='active',lease_owner=null,lease_until=null,client_ref=?
        where id=? and revision=? and status in ('active','reauth_required') and scope is null
        and (lease_until is null or lease_until<=${this.now})
        and (select count(*) from connections where oauth_grant_id=provider_oauth_grants.id)=?
        and ${target.members.map(() => bound).join(" and ")}
        and ${members
          .map(
            () => `not exists (select 1 from connections c join trigger_subscriptions t on t.connection_id=c.id
          where c.id=? and t.mode <> 'resource-set' and t.status in ('active','deleting')
          and (c.provider_account_id is null or c.provider_account_id<>?))`,
          )
          .join(" and ")} returning id`,
        values: [
          await this.codec.encode(JSON.stringify(credential)),
          revision,
          time,
          credentialClientRef(credential),
          target.id,
          target.revision,
          members.length,
          ...target.members.flatMap((m) => [m.id, m.revision]),
          ...members.flatMap((m, i) => [bindings[i]!.id, m.profile.accountId]),
        ],
      },
      ...(await Promise.all(
        members.map(async (member, i) => ({
          sql: `update connections set revision=?,value=?,updated_at=?,provider_account_id=?
          where id=? and oauth_grant_id=? and exists (select 1 from provider_oauth_grants where id=? and revision=?) returning id`,
          values: [
            crypto.randomUUID(),
            await this.encodeMember(target.id, credential, member),
            time,
            member.profile.accountId,
            bindings[i]!.id,
            target.id,
            target.id,
            revision,
          ],
        })),
      )),
    ]);
    if (!results[target.members.length]?.length)
      throw new ConnectionError("connection_changed", "The shared grant changed or is refreshing. Preview it again.");
    return bindings.map((row) => row.id);
  }

  async create(credential: OAuthCredential, members: GrantMember[]): Promise<string[]> {
    if (members.length < 2) throw new Error("A shared grant requires multiple connections.");
    const id = crypto.randomUUID();
    const fences = members.map(({ service, name, generation }) => retirementMatches(service, name, generation));
    const time = new Date().toISOString();
    const inserts = await Promise.all(
      members.map(async (member) => ({
        sql: `insert into connections (id,revision,service,connection_name,value,updated_at,provider_account_id,oauth_grant_id)
        select ?,?,?,?,?,?,?,id from provider_oauth_grants where id = ? returning id`,
        values: [
          crypto.randomUUID(),
          crypto.randomUUID(),
          member.service,
          member.name,
          await this.encodeMember(id, credential, member),
          time,
          member.profile.accountId,
          id,
        ],
      })),
    );
    const results = await this.transaction([
      ...members
        .toSorted((a, b) => a.service.localeCompare(b.service))
        .map((m) => lockRetirement(m.service, m.name, m.generation)),
      {
        sql: `insert into provider_oauth_grants (id,protocol,value,status,revision,updated_at,client_ref)
          select ?,'google-workspace-v1',?,'active',?,?,? where ${fences.map((f) => f.sql).join(" and ")}
          and not exists (select 1 from connections where ${members.map(() => "(service = ? and connection_name = ?)").join(" or ")})`,
        values: [
          id,
          await this.codec.encode(JSON.stringify(credential)),
          crypto.randomUUID(),
          time,
          credentialClientRef(credential),
          ...fences.flatMap((f) => f.values),
          ...members.flatMap((m) => [m.service, m.name]),
        ],
      },
      ...inserts,
    ]);
    return results.slice(-members.length).map(([row]) => {
      if (!row) throw new ConnectionError("connection_changed", "A connection changed during consent. Start again.");
      return readString(row, "id");
    });
  }

  async read(binding: GrantBinding): Promise<ProviderGrant> {
    const [[row]] = await this.transaction([
      {
        sql: `select revision,status,value from provider_oauth_grants where id=? and scope is null and ${bound}`,
        values: [binding.grantId, binding.id, binding.revision],
      },
    ]);
    if (!row) throw new ConnectionError("connection_changed", "The shared connection changed.");
    if (row.status !== "active") throw new ConnectionError("oauth_reauth_required", "Reconnect this Google account.");
    return {
      revision: readString(row, "revision"),
      credential: JSON.parse(await this.codec.decode(readString(row, "value"))),
    };
  }

  async acquire(binding: GrantBinding, revision: string, owner: string): Promise<boolean> {
    const [[row]] = await this.transaction([
      {
        sql: `update provider_oauth_grants set lease_owner=?, lease_until=${this.now}+90
      where id=? and revision=? and status='active' and (lease_until is null or lease_until<=${this.now}) and ${bound} returning id`,
        values: [owner, binding.grantId, revision, binding.id, binding.revision],
      },
    ]);
    return !!row;
  }

  async finish(
    id: string,
    revision: string,
    owner: string,
    credential?: OAuthCredential,
    invalid = false,
  ): Promise<boolean> {
    const [[row]] = await this.transaction([
      {
        sql: `update provider_oauth_grants set lease_owner=null,lease_until=null,
      status=?,value=coalesce(?,value),revision=coalesce(?, revision),updated_at=? where id=? and revision=? and status='active' and lease_owner=? and lease_until>${this.now} returning id`,
        values: [
          invalid ? "reauth_required" : "active",
          credential ? await this.codec.encode(JSON.stringify(credential)) : null,
          credential || invalid ? crypto.randomUUID() : null,
          new Date().toISOString(),
          id,
          revision,
          owner,
        ],
      },
    ]);
    return !!row;
  }

  // Called inside the same transaction as retirement. A failed fence never marks the grant.
  claimRevocation(service: string, name: string, owner: string, retirement: RequestStatement): RequestStatement {
    return {
      sql: `update provider_oauth_grants set status='revoking',lease_owner=?,lease_until=${this.now}+120
      where id=(select oauth_grant_id from connections where service=? and connection_name=?)
      and (select count(*) from connections where oauth_grant_id=provider_oauth_grants.id)=1 and ${retirement.sql}`,
      values: [owner, service, name, ...retirement.values],
    };
  }

  async revoking(id: string, owner: string): Promise<OAuthCredential | undefined> {
    const [[row]] = await this.transaction([
      {
        sql: "select value from provider_oauth_grants where id=? and status='revoking' and lease_owner=?",
        values: [id, owner],
      },
    ]);
    return row ? JSON.parse(await this.codec.decode(readString(row, "value"))) : undefined;
  }

  async revoked(id: string, owner: string, failed: boolean): Promise<void> {
    const action = failed
      ? "update provider_oauth_grants set value=null,status='revoke_failed',updated_at=?,lease_owner=null,lease_until=null"
      : "delete from provider_oauth_grants";
    await this.transaction([
      {
        sql: `${action} where id=? and status='revoking' and lease_owner=?`,
        values: failed ? [new Date().toISOString(), id, owner] : [id, owner],
      },
    ]);
  }

  async cleanup(): Promise<void> {
    await this.transaction([
      {
        sql: `update provider_oauth_grants set status='revoke_failed',value=null,lease_owner=null,lease_until=null,updated_at=? where status='revoking' and lease_until<=${this.now}`,
        values: [new Date().toISOString()],
      },
      {
        sql: "delete from provider_oauth_grants where status='revoke_failed' and updated_at<?",
        values: [new Date(Date.now() - 86400000).toISOString()],
      },
    ]);
  }
}
