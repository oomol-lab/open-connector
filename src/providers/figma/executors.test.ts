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

function v2OrV1(url: URL, v2: unknown, v1: unknown): Response {
  return Response.json(url.pathname.startsWith("/v2/") ? v2 : v1);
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
      context((url) => v2OrV1(url, { name: "Team", folders }, { name: "Team", projects: folders }), seen),
    );

    expect(seen.map((request) => request.url.pathname)).toEqual(["/v2/teams/team-1/folders"]);
    expect(result).toEqual({ projects: folders, raw: { name: "Team", folders } });
  });

  it("reads folder metadata through the v2 endpoint", async () => {
    const seen: SeenRequest[] = [];
    const metadata = { id: "folder-1", name: "Design", file_count: 2 };
    const result = await figmaActionHandlers.get_project_metadata(
      { projectId: "folder-1" },
      context((url) => v2OrV1(url, metadata, metadata), seen),
    );

    expect(seen.map((request) => request.url.pathname)).toEqual(["/v2/folders/folder-1/meta"]);
    expect(result).toEqual({ metadata });
  });

  it("lists folder files through the v2 endpoint with branch data", async () => {
    const seen: SeenRequest[] = [];
    const files = [{ key: "file-1", name: "Homepage", last_modified: "2026-08-10T00:00:00Z" }];
    const result = await figmaActionHandlers.list_project_files(
      { projectId: "folder-1", branchData: true },
      context((url) => v2OrV1(url, { name: "Design", files }, { name: "Design", files }), seen),
    );

    expect(seen.map((request) => request.url.pathname)).toEqual(["/v2/folders/folder-1/files"]);
    expect(seen[0]?.url.searchParams.get("branch_data")).toBe("true");
    expect(result).toEqual({ files, raw: { name: "Design", files } });
  });

  it.each([403, 404])("falls back to the v1 folder endpoints when v2 returns %i", async (status) => {
    const seen: SeenRequest[] = [];
    const folders = [{ id: "legacy-1", name: "Legacy" }];
    const result = await figmaActionHandlers.list_team_projects(
      { teamId: "team-1" },
      context((url) => {
        if (url.pathname.startsWith("/v2/")) {
          return Response.json({ message: "unsupported" }, { status });
        }
        return Response.json({ name: "Team", projects: folders });
      }, seen),
    );

    expect(seen.map((request) => request.url.pathname)).toEqual([
      "/v2/teams/team-1/folders",
      "/v1/teams/team-1/projects",
    ]);
    expect(result).toEqual({ projects: folders, raw: { name: "Team", projects: folders } });
  });

  it.each([
    [404, 403, 404],
    [403, 404, 403],
    [404, 429, 429],
  ])("reports the right failure when v2 is %i and v1 is %i", async (primary, fallback, expected) => {
    const request = figmaActionHandlers.get_project_metadata(
      { projectId: "folder-1" },
      context((url) => Response.json({}, { status: url.pathname.startsWith("/v2/") ? primary : fallback })),
    );

    await expect(request).rejects.toMatchObject({ status: expected });
  });

  it("advertises the folder scopes and requests folder metadata read for public OAuth", () => {
    expect(action("list_team_projects").requiredScopes).toEqual(["folders:read"]);
    expect(action("list_project_files").requiredScopes).toEqual(["folders:read"]);
    expect(action("get_project_metadata").requiredScopes).toEqual(["folder_metadata:read"]);
    expect(figmaPublicOAuthScopes).toContain("folder_metadata:read");
  });
});
