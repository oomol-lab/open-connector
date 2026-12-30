import type { Readable } from "node:stream";

import { build } from "esbuild";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { builtinModules, createRequire } from "node:module";
import { join } from "node:path";

interface WorkerProbe {
  run(name: string, input?: unknown): Promise<void>;
  stop(): Promise<void>;
}

/** An isolated workerd with a loopback-only network and a test-only trust root. */
export async function startWorkerProbe(directory: string): Promise<WorkerProbe> {
  const bundle = await build({
    entryPoints: [join(import.meta.dirname, "worker.ts")],
    // Match Wrangler's browser entry resolution as well as the workerd condition.
    // A Node build can load a different SDK even with nodejs_compat enabled.
    platform: "browser",
    conditions: ["workerd"],
    external: ["cloudflare:*", "node:*", ...builtinModules],
    target: "es2022",
    format: "esm",
    bundle: true,
    minify: true,
    metafile: true,
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire('/worker.mjs');" },
    outfile: join(directory, "worker.mjs"),
  });
  if (Object.keys(bundle.metafile.inputs).some((file) => file.includes("node_modules/ssh2/"))) {
    throw new Error("The Workers build imported the Node SSH transport.");
  }
  await writeFile(
    join(directory, "probe.capnp"),
    `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "main", worker = (
      modules = [(name = "worker.mjs", esModule = embed "worker.mjs")],
      compatibilityDate = "2026-07-02", compatibilityFlags = ["nodejs_compat", "global_fetch_strictly_public"]
    )),
    (name = "internet", network = (
      allow = ["127.0.0.1/32"], tlsOptions = (trustedCertificates = [embed "mail.pem"])
    ))
  ],
  sockets = [(name = "http", address = "127.0.0.1:0", http = (), service = "main")]
);
`,
  );
  const binary: string = createRequire(import.meta.url)("workerd").default;
  const child = spawn(binary, ["serve", "probe.capnp", "--control-fd=3"], {
    cwd: directory,
    stdio: ["ignore", "ignore", "pipe", "pipe"],
  });
  let diagnostics = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    diagnostics += chunk.toString();
  });
  const exited = once(child, "exit");
  const stop = async (): Promise<void> => {
    child.kill();
    await exited;
  };
  try {
    const [line] = await Promise.race([
      once(child.stdio[3] as Readable, "data", { signal: AbortSignal.timeout(10000) }),
      exited.then(() => {
        throw new Error(`workerd exited: ${diagnostics}`);
      }),
    ]);
    const { port } = JSON.parse(line.toString().split("\n")[0]) as { port: number };
    return {
      async run(name, input) {
        const response = await fetch(`http://127.0.0.1:${port}/${name}`, {
          method: "POST",
          body: JSON.stringify(input ?? {}),
          signal: AbortSignal.timeout(20000),
        });
        if (!response.ok) throw new Error(`${await response.text()}\n${diagnostics}`);
      },
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
