import { mkdir, statfs, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { WechatImages } from "../src/providers/wechat_archive/images.ts";
import { archiveInventory, withArchiveAttachment } from "../src/providers/wechat_archive/incremental.ts";

interface ConversionResult {
  source: string;
  sha256?: string;
  size_bytes?: number;
  width?: number;
  height?: number;
  error?: string;
}

// Use the same conversion cache as the download action.
const root = resolve(process.env.WECHAT_ARCHIVE_PATH?.trim() || join(homedir(), "WeChat-Archive"));
const images = new WechatImages();
const inventory = await archiveInventory(root);
const files = inventory.files.filter((file) => file.path.endsWith(".wxgf"));
await mkdir(images.root, { recursive: true, mode: 0o700 });
const results: ConversionResult[] = [];
for (const file of files) {
  try {
    const space = await statfs(images.root);
    if (space.bavail * space.bsize < 2 * 1024 ** 3) throw new Error("Insufficient disk space for conversion");
    const image = await withArchiveAttachment(root, file.path, file.fingerprint, undefined, (source) =>
      images.convert(source),
    );
    results.push({
      source: file.path,
      sha256: image.sha256,
      size_bytes: image.size_bytes,
      width: image.width,
      height: image.height,
    });
  } catch (error) {
    results.push({ source: file.path, error: error instanceof Error ? error.message : String(error) });
  }
  if (results.length % 25 === 0) console.log(`Processed ${results.length}/${files.length} WXGF files`);
}
const failed = results.filter((result) => result.error).length;
const report = {
  completed_at: new Date().toISOString(),
  archive: root,
  output: images.root,
  total: files.length,
  converted: files.length - failed,
  failed,
  output_bytes: results.reduce((sum, result) => sum + (result.size_bytes ?? 0), 0),
  results,
};
const reportPath = join(images.root, "conversion-report.json");
await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
console.log(
  JSON.stringify({
    total: report.total,
    converted: report.converted,
    failed,
    output_bytes: report.output_bytes,
    report: reportPath,
  }),
);
if (failed) process.exitCode = 1;
