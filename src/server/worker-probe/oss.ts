import type { ExecutionContext } from "../../core/types.ts";

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { credentialValidators, executors } from "../../providers/aliyun_oss/executors.ts";

export async function checkAliyunOss(): Promise<void> {
  const values = {
    endpoint: "oss-cn-hangzhou.aliyuncs.com",
    bucket: "documents",
    accessKeyId: "example-id",
    accessKeySecret: "example-secret",
  };
  const objectKey = "reports/文 #1.txt";
  const body = "sample content";
  const methods: string[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    methods.push(request.method);
    assert.match(request.headers.get("authorization") ?? "", /^OSS example-id:[a-zA-Z0-9+/]+=*$/);
    if (url.hostname === values.endpoint) {
      return new Response(
        "<ListAllMyBucketsResult><Buckets><Bucket><Name>documents</Name></Bucket></Buckets>" +
          "<Owner><ID>1</ID><DisplayName>test</DisplayName></Owner></ListAllMyBucketsResult>",
      );
    }
    assert.equal(url.hostname, "documents." + values.endpoint);
    if (url.searchParams.has("list-type")) {
      assert.equal(url.searchParams.get("continuation-token"), "next");
      return new Response(
        `<ListBucketResult><KeyCount>1</KeyCount><Contents><Key>${objectKey}</Key></Contents></ListBucketResult>`,
      );
    }
    assert.equal(url.pathname, "/reports/%E6%96%87%20%231.txt");
    if (request.method === "PUT") {
      assert.equal(await request.text(), body);
      assert.equal(request.headers.get("content-md5"), createHash("md5").update(body).digest("base64"));
    }
    if (request.method === "DELETE") return new Response(null, { status: 204 });
    return new Response(request.method === "GET" ? body : null, { headers: { etag: "sample" } });
  };

  const originalFetch = globalThis.fetch;
  globalThis.fetch = fetcher;
  try {
    const validation = await credentialValidators.customCredential!({ values }, { fetcher });
    assert.equal(validation?.metadata?.firstBucketName, values.bucket);
    const context: ExecutionContext = {
      getCredential: async () => ({
        authType: "custom_credential",
        values,
        profile: { accountId: values.accessKeyId, displayName: "OSS", grantedScopes: [] },
        metadata: validation?.metadata ?? {},
      }),
      transitFiles: {
        maxBytes: 1024,
        async create(file) {
          assert.equal(await file.text(), body);
          return {
            fileId: "out",
            downloadUrl: "https://example.test/out",
            name: file.name,
            mimeType: file.type,
            sizeBytes: file.size,
          };
        },
        async read() {
          throw new Error("Unexpected transit file read");
        },
        async delete() {
          return false;
        },
      },
    };
    const execute = async (name: string, input: Record<string, unknown> = { objectKey }) => {
      const result = await executors[`aliyun_oss.${name}`]!(input, context);
      assert.ok(result.ok, name + ": " + result.error?.message);
      return result.output as Record<string, unknown>;
    };
    assert.equal((await execute("list_buckets", {})).isTruncated, false);
    const listing = await execute("list_objects", { bucket: values.bucket, continuationToken: "next" });
    assert.equal(listing.keyCount, 1);
    assert.equal((await execute("put_object", { objectKey, contentText: body })).etag, "sample");
    const metadata = (await execute("head_object")).object as { etag: string };
    assert.equal(metadata.etag, "sample");
    assert.equal((await execute("download_object")).sizeBytes, body.length);
    assert.equal((await execute("delete_object")).deleted, true);
    const signed = new URL(String((await execute("generate_presigned_url")).url));
    assert.equal(signed.pathname, "/reports/%E6%96%87%20%231.txt");
    assert.equal(signed.searchParams.get("OSSAccessKeyId"), values.accessKeyId);
    assert.ok(signed.searchParams.get("Signature"));
    assert.deepEqual(methods, ["GET", "GET", "GET", "PUT", "HEAD", "GET", "DELETE"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
}
