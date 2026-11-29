import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const script = join(import.meta.dirname, "copy-catalog-assets.ts");
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("copy-catalog-assets CLI", () => {
  it("copies only the providers named by OPENCONNECTOR_PROVIDERS", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "open-connector-copy-catalog-review-"));
    temporaryDirectories.push(cwd);
    await mkdir(join(cwd, "catalog/apps"), { recursive: true });
    await mkdir(join(cwd, "src/providers"), { recursive: true });
    await writeFile(
      join(cwd, "src/providers/registry.cloudflare.generated.ts"),
      'export const executorModules = { alpha: () => {} }; export const excludedServices = ["bravo", "sftp"];',
    );
    for (const service of ["alpha", "bravo", "sftp"]) {
      await writeFile(join(cwd, "catalog/apps", `${service}.json`), JSON.stringify({ service }));
    }

    const copy = (providers: string) =>
      spawnSync(process.execPath, [script], {
        cwd,
        encoding: "utf8",
        env: { ...process.env, OPENCONNECTOR_PROVIDERS: providers },
      });

    const result = copy("alpha");
    expect(result.status, result.stderr).toBe(0);
    const index = JSON.parse(await readFile(join(cwd, "dist/web/catalog/index.json"), "utf8")) as {
      providerCount: number;
    };
    expect(index.providerCount).toBe(1);
    const chunkPath = join(cwd, "dist/web/catalog/apps-0000.json");
    const chunk = await readFile(chunkPath, "utf8");
    expect(JSON.parse(chunk)).toEqual([{ service: "alpha" }]);

    for (const unavailable of ["bravo", "sftp"]) {
      const rejected = copy(`alpha,${unavailable}`);
      expect(rejected.status).toBe(1);
      expect(rejected.stderr).toContain(`excluded from the generated Cloudflare Workers registry: ${unavailable}`);
      expect(await readFile(chunkPath, "utf8")).toBe(chunk);
    }
  });
});
