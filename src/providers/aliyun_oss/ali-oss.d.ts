// @types/ali-oss only declares the package's default entry point.
declare module "ali-oss/lib/browser/client.js" {
  import type OSS from "ali-oss";
  const Client: new (options: OSS.Options) => Omit<OSS, "listBuckets">;
  export default Client;
}

declare module "ali-oss/lib/bucket.js" {
  import type OSS from "ali-oss";
  const bucket: Pick<OSS, "listBuckets">;
  export default bucket;
}

declare module "ali-oss/lib/common/client/initOptions.js" {
  import type OSS from "ali-oss";
  export default function initOptions(options: OSS.Options): OSS.Options;
}
