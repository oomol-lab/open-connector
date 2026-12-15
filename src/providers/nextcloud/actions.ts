import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "nextcloud";
const pathSchema = s.nonWhitespaceString(
  "A decoded path relative to the authenticated Nextcloud user's files root. Pass literal filenames, not URL-encoded paths.",
);
const optionalPathSchema = s.optional(pathSchema);
const limitSchema = s.integer("The maximum number of entries to return.", { minimum: 1, maximum: 1000 });

const fileEntrySchema = s.looseRequiredObject(
  "A Nextcloud file or directory entry.",
  {
    path: s.string("The decoded path relative to the authenticated user's files root."),
    name: s.string("The entry display name."),
    type: s.stringEnum("The entry type.", ["file", "directory", "unknown"]),
    href: s.string("The WebDAV resource URL path returned by Nextcloud."),
    fileId: s.nullableString("Server file ID used in Nextcloud file links."),
    contentType: s.nullableString("The MIME type reported by Nextcloud, when available."),
    sizeBytes: s.nullableInteger("The content length in bytes, when available."),
    uploadedAt: s.nullableString("The server upload time in ISO 8601 format, when available."),
    createdAt: s.nullableString("The file creation time in ISO 8601 format, when supplied by Nextcloud."),
    lastModified: s.nullableString("The server's last-modified timestamp, when available."),
    etag: s.nullableString("The entity tag, when available."),
    permissions: s.nullableString("The Nextcloud permissions string, when available."),
  },
  {
    optional: ["fileId", "contentType", "sizeBytes", "uploadedAt", "createdAt", "lastModified", "etag", "permissions"],
  },
);

const userSchema = s.looseRequiredObject(
  "The authenticated Nextcloud user.",
  {
    id: s.string("The Nextcloud user ID."),
    displayName: s.string("The user's display name."),
    email: s.nullableString("The user's email address, when available."),
    enabled: s.nullableBoolean("Whether the user account is enabled, when reported."),
    storageLocation: s.nullableString("The user's storage location, when reported."),
  },
  { optional: ["email", "enabled", "storageLocation"] },
);

const downloadedFileSchema = s.requiredObject("A file stored in the local transit-file store.", {
  name: s.string("The downloaded filename."),
  mimeType: s.string("The downloaded MIME type."),
  sizeBytes: s.nonNegativeInteger("The downloaded file size in bytes."),
  downloadUrl: s.url("A local transit-file URL for retrieving the downloaded file."),
});

export const nextcloudActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "get_current_user",
    operationType: "read",
    description: "Get the authenticated Nextcloud user's account details.",
    inputSchema: s.object("The input payload for getting the authenticated Nextcloud user.", {}),
    outputSchema: s.requiredObject("The authenticated Nextcloud user.", { user: userSchema }),
  }),
  defineProviderAction(service, {
    name: "list_directory",
    operationType: "read",
    description:
      "List files and subdirectories in path order. Follow nextCursor until null to read the whole directory. Entries added before the cursor are found on the next scan.",
    inputSchema: s.object(
      "Input parameters for listing a Nextcloud directory.",
      {
        path: optionalPathSchema,
        limit: limitSchema,
        cursor: s.nonWhitespaceString(
          "The nextCursor from the previous page of this directory; omit for the first page.",
        ),
      },
      { optional: ["path", "limit", "cursor"] },
    ),
    outputSchema: s.requiredObject("The entries returned from a Nextcloud directory listing.", {
      path: s.string("The requested directory path."),
      entries: s.array("The files and subdirectories in the requested directory.", fileEntrySchema),
      nextCursor: s.nullableString("Pass as cursor for the next page of this directory, or null when complete."),
    }),
  }),
  defineProviderAction(service, {
    name: "get_file_info",
    operationType: "read",
    description: "Get metadata for one Nextcloud file or directory without downloading its contents.",
    inputSchema: s.requiredObject("Input parameters for retrieving Nextcloud file metadata.", { path: pathSchema }),
    outputSchema: s.requiredObject("The requested Nextcloud file or directory metadata.", { entry: fileEntrySchema }),
  }),
  defineProviderAction(service, {
    name: "search_files",
    operationType: "read",
    description: "Search the authenticated Nextcloud user's files by display name using WebDAV basicsearch.",
    inputSchema: s.object(
      "Input parameters for searching Nextcloud files.",
      {
        query: s.nonWhitespaceString("Text to match in file and directory display names."),
        path: optionalPathSchema,
        limit: limitSchema,
      },
      { optional: ["path", "limit"] },
    ),
    outputSchema: s.requiredObject("The matching Nextcloud file and directory entries.", {
      query: s.string("The search query."),
      path: s.string("The search scope path."),
      entries: s.array("The matching files and directories.", fileEntrySchema),
    }),
  }),
  defineProviderAction(service, {
    name: "download_file",
    operationType: "read",
    description: "Download one Nextcloud file into the local transit-file store for the caller to retrieve.",
    inputSchema: s.requiredObject("Input parameters for downloading a Nextcloud file.", { path: pathSchema }),
    outputSchema: s.requiredObject("The local transit-file handle for the downloaded Nextcloud file.", {
      file: downloadedFileSchema,
    }),
  }),
];
