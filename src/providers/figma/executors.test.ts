import { describe, expect, it } from "vitest";
import { figmaActions } from "./actions.ts";
import { figmaActionHandlers } from "./executors.ts";
import { figmaPublicOAuthScopes } from "./scopes.ts";

interface SeenRequest {
  url: URL;
  init?: RequestInit;
}

function context(respond: (url: URL) => Response, seen: SeenRequest[] = []) {
  return {
    auth: { type: "api_key" as const, token: "figma-token" },
    fetcher: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input.toString());
      seen.push({ url, init });
      return respond(url);
    }) as typeof fetch,
  };
}

function action(name: string) {
  const definition = figmaActions.find((candidate) => candidate.name === name);
  if (!definition) {
    throw new Error(`missing figma action ${name}`);
  }
  return definition;
}

describe("Figma folder actions", () => {
  it("lists team folders through the v2 endpoint and maps the folders envelope", async () => {
    const seen: SeenRequest[] = [];
    const folders = [{ id: "folder-1", name: "Design", parent_folder_id: null }];
    const result = await figmaActionHandlers.list_team_projects(
      { teamId: "team-1" },
      context(() => Response.json({ name: "Team", folders }), seen),
    );

    expect(seen.map((request) => request.url.pathname)).toEqual(["/v2/teams/team-1/folders"]);
    expect(result).toEqual({ projects: folders, raw: { name: "Team", folders } });
  });

  it("reads folder metadata through the v2 endpoint", async () => {
    const seen: SeenRequest[] = [];
    const metadata = { id: "folder-1", name: "Design", file_count: 2 };
    const result = await figmaActionHandlers.get_project_metadata(
      { projectId: "folder-1" },
      context(() => Response.json(metadata), seen),
    );

    expect(seen.map((request) => request.url.pathname)).toEqual(["/v2/folders/folder-1/meta"]);
    expect(result).toEqual({ metadata });
  });

  it("lists folder files through the v2 endpoint with branch data", async () => {
    const seen: SeenRequest[] = [];
    const files = [{ key: "file-1", name: "Homepage", last_modified: "2026-08-10T00:00:00Z" }];
    const result = await figmaActionHandlers.list_project_files(
      { projectId: "folder-1", branchData: true },
      context(() => Response.json({ name: "Design", files }), seen),
    );

    expect(seen.map((request) => request.url.pathname)).toEqual(["/v2/folders/folder-1/files"]);
    expect(seen[0]?.url.searchParams.get("branch_data")).toBe("true");
    expect(result).toEqual({ files, raw: { name: "Design", files } });
  });

  it.each([{ folders: [] }, { folders: [{ id: "child", name: "Nested", parent_folder_id: "parent/1" }] }])(
    "lists direct subfolders, including an empty folder",
    async ({ folders }) => {
      const seen: SeenRequest[] = [];
      const result = await figmaActionHandlers.list_folder_subfolders(
        { folderId: "parent/1" },
        context(() => Response.json({ folders }), seen),
      );
      expect(seen.map((request) => request.url.pathname)).toEqual(["/v2/folders/parent%2F1/folders"]);
      expect(new Headers(seen[0]?.init?.headers).get("x-figma-token")).toBe("figma-token");
      expect(result).toEqual({ folders, raw: { folders } });
    },
  );

  it.each([
    ["list_team_projects", { teamId: "team" }],
    ["get_project_metadata", { projectId: "folder" }],
    ["list_project_files", { projectId: "folder" }],
    ["list_folder_subfolders", { folderId: "folder" }],
  ] as const)("does not retry failed %s requests through legacy endpoints", async (name, input) => {
    for (const status of [403, 404, 429, 500]) {
      const seen: SeenRequest[] = [];
      const request = figmaActionHandlers[name](
        input,
        context(() => Response.json({ message: "upstream failure" }, { status }), seen),
      );
      await expect(request).rejects.toMatchObject({
        status: status === 404 ? 400 : status,
        message: "upstream failure",
      });
      expect(seen).toHaveLength(1);
      expect(seen[0]?.url.pathname).toMatch(/^\/v2\//);
    }
  });

  it.each([undefined, ".", "..", " .. "])("rejects invalid folder ID %s before making a request", async (folderId) => {
    const seen: SeenRequest[] = [];
    await expect(
      figmaActionHandlers.list_folder_subfolders(
        { folderId },
        context(() => Response.json({}), seen),
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(seen).toHaveLength(0);
  });

  it.each([
    { folders: null },
    { folders: [null] },
    { folders: [{ name: "Missing ID", parent_folder_id: "parent" }] },
    { folders: [{ id: "child", name: 42, parent_folder_id: "parent" }] },
    { folders: [{ id: "child", name: "Missing parent" }] },
    { folders: [{ id: "child", name: "Bad parent", parent_folder_id: 42 }] },
  ])("rejects malformed subfolder lists: %j", async (payload) => {
    await expect(
      figmaActionHandlers.list_folder_subfolders(
        { folderId: "parent" },
        context(() => Response.json(payload)),
      ),
    ).rejects.toMatchObject({ status: 502 });
  });

  it("advertises the folder scopes and requests folder metadata read for public OAuth", () => {
    expect(action("list_team_projects").requiredScopes).toEqual(["folders:read"]);
    expect(action("list_project_files").requiredScopes).toEqual(["folders:read"]);
    expect(action("get_project_metadata").requiredScopes).toEqual(["folder_metadata:read"]);
    expect(action("list_folder_subfolders").requiredScopes).toEqual(["folders:read"]);
    expect(figmaPublicOAuthScopes).not.toContain("folders:read");
    expect(figmaPublicOAuthScopes).toContain("folder_metadata:read");
  });
});
