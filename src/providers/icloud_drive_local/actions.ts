import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "icloud_drive_local";
const pathSchema = s.nonWhitespaceString(
  "A slash-separated path relative to the iCloud Drive root. Absolute paths and traversal segments are rejected.",
  { maxLength: 4096 },
);
const optionalPathSchema = s.optional(pathSchema);
const limitSchema = s.integer("The maximum number of entries to return.", {
  minimum: 1,
  maximum: 1000,
  default: 200,
});

const fileEntrySchema = s.requiredObject("Metadata for one local iCloud Drive entry.", {
  path: s.string("The slash-separated path relative to the iCloud Drive root."),
  name: s.string("The entry's file or directory name."),
  type: s.stringEnum("The local filesystem entry type.", ["file", "directory", "symlink", "other"]),
  sizeBytes: s.nullableInteger("The regular-file size in bytes, or null for other entry types."),
  mimeType: s.nullableString("The MIME type inferred from the filename, or null for non-files."),
  createdAt: s.dateTime("The local filesystem creation time."),
  modifiedAt: s.dateTime("The local filesystem modification time."),
  dataless: s.nullableBoolean(
    "Whether macOS marks the file as an unhydrated iCloud placeholder. Null means the action did not inspect placeholder flags.",
  ),
});

const transitFileSchema = s.requiredObject("The downloaded document stored in local transit storage.", {
  fileId: s.nonEmptyString("The local transit file identifier."),
  downloadUrl: s.url("The local URL used to retrieve the transit file."),
  sizeBytes: s.nonNegativeInteger("The downloaded file size in bytes."),
  name: s.nonEmptyString("The downloaded filename."),
  mimeType: s.nonEmptyString("The downloaded file MIME type."),
});

export const icloudDriveLocalActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "get_status",
    operationType: "read",
    description:
      "Check whether this Node.js host is macOS and its current user's local iCloud Drive mount is ready for read-only access and placeholder hydration.",
    inputSchema: s.object("No input is required.", {}),
    outputSchema: s.requiredObject("Local iCloud Drive readiness.", {
      platform: s.string("The host platform reported by Node.js."),
      platformSupported: s.boolean("Whether the provider is running on macOS."),
      rootPath: s.string("The user-relative path of the mounted iCloud Drive root."),
      rootAvailable: s.boolean("Whether the mounted root exists as a real directory rather than a symlink."),
      rootReadable: s.boolean("Whether the current process can read the mounted root."),
      hydrationAvailable: s.boolean("Whether the macOS brctl command is available for placeholder hydration."),
      ready: s.boolean("Whether local reads and placeholder hydration are ready."),
      reason: s.nullableString("A readiness failure reason, or null when ready."),
    }),
    followUpActions: [`${service}.list_directory`],
  }),
  defineProviderAction(service, {
    name: "list_directory",
    operationType: "read",
    description:
      "List immediate entries in a local iCloud Drive directory, folders first, without following symbolic links. Pass nextCursor as cursor with the same path until nextCursor is null. Entries added before the cursor appear on a fresh scan.",
    inputSchema: s.object(
      "Input parameters for listing a local iCloud Drive directory.",
      {
        path: optionalPathSchema,
        limit: limitSchema,
        cursor: s.nonWhitespaceString(
          "The nextCursor from the previous page of this directory. Omit for the first page.",
        ),
      },
      { optional: ["path", "limit", "cursor"] },
    ),
    outputSchema: s.requiredObject("One page of a local iCloud Drive directory listing.", {
      path: s.string("The listed path relative to the iCloud Drive root, or an empty string for the root."),
      entries: s.array("The immediate directory entries.", fileEntrySchema),
      truncated: s.boolean("Whether more immediate entries remain after this page."),
      nextCursor: s.nullableString("Pass as cursor to continue this listing, or null when complete."),
    }),
    followUpActions: [`${service}.get_file_info`, `${service}.download_file`],
  }),
  defineProviderAction(service, {
    name: "get_file_info",
    operationType: "read",
    description:
      "Get local filesystem metadata and exact macOS placeholder state for one iCloud Drive file, directory, or symbolic link without reading its contents.",
    inputSchema: s.requiredObject("Input parameters for reading local iCloud Drive metadata.", {
      path: pathSchema,
    }),
    outputSchema: s.requiredObject("The requested local iCloud Drive entry metadata.", {
      entry: fileEntrySchema,
    }),
    followUpActions: [`${service}.download_file`],
  }),
  defineProviderAction(service, {
    name: "search_files",
    operationType: "read",
    description:
      "Recursively search local iCloud Drive entry names with a case-insensitive substring match without traversing symbolic links.",
    inputSchema: s.object(
      "Input parameters for recursive local iCloud Drive filename search.",
      {
        query: s.nonWhitespaceString("Text to match in file and directory names.", { maxLength: 255 }),
        path: optionalPathSchema,
        limit: limitSchema,
      },
      { optional: ["path", "limit"] },
    ),
    outputSchema: s.requiredObject("Recursive local iCloud Drive filename matches.", {
      query: s.string("The normalized case-insensitive search text."),
      path: s.string("The searched path relative to the iCloud Drive root, or an empty string for the root."),
      entries: s.array("Matching files, directories, symbolic links, and other entries.", fileEntrySchema),
      scannedEntries: s.nonNegativeInteger("The number of descendant entries inspected."),
      truncated: s.boolean("Whether the result or traversal safety limit stopped the search early."),
    }),
    followUpActions: [`${service}.get_file_info`, `${service}.download_file`],
  }),
  defineProviderAction(service, {
    name: "download_file",
    operationType: "read",
    description:
      "Hydrate one dataless iCloud placeholder when necessary, then read the regular file without following symbolic links and store it in local transit storage.",
    inputSchema: s.requiredObject("Input parameters for downloading a local iCloud Drive file.", {
      path: pathSchema,
    }),
    outputSchema: s.requiredObject("The local transit-file handle for the downloaded iCloud Drive document.", {
      file: transitFileSchema,
    }),
  }),
];
