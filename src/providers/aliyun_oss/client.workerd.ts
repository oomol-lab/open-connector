import type OSS from "ali-oss";

import Client from "ali-oss/lib/browser/client.js";
import bucket from "ali-oss/lib/bucket.js";
import initOptions from "ali-oss/lib/common/client/initOptions.js";

// Wrangler selects ali-oss's prebuilt browser bundle, which reads window at
// import time. Use the SDK sources with the shared option parser instead:
// the browser initializer reads location and omits listBuckets due to CORS.
// Requests still go through the guarded urllib adapter supplied by the provider.
export default class WorkerOssClient extends Client {
  constructor(options: OSS.Options) {
    super(initOptions(options));
  }

  listBuckets: OSS["listBuckets"] = bucket.listBuckets;
}
