import { describe, expect, it, vi } from "vitest";
import {
  createHeygenApiKeyAuth,
  createHeygenOAuthAuth,
  heygenActionHandlers,
  validateHeygenCredential,
} from "./runtime.ts";

describe("HeyGen authentication", () => {
  it("validates OAuth credentials against the OAuth API origin", async () => {
    const auth = createHeygenOAuthAuth("heygen-access-token", "Bearer");
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(input.toString()).toBe("https://api.heygen.com/v3/users/me");
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer heygen-access-token");
      expect(headers.has("x-api-key")).toBe(false);
      return Response.json({
        data: {
          email: "owner@example.com",
          username: "owner",
        },
      });
    });

    const result = await validateHeygenCredential(auth, { fetcher });

    expect(result).toMatchObject({
      profile: {
        accountId: "owner@example.com",
        displayName: "owner@example.com",
      },
      metadata: {
        apiBaseUrl: "https://api.heygen.com",
        authHeaderName: "Authorization",
        validationEndpoint: "/v3/users/me",
      },
    });
  });

  it("executes OAuth actions with Bearer authentication", async () => {
    const auth = createHeygenOAuthAuth("heygen-access-token", "Bearer");
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(input.toString()).toBe("https://api.heygen.com/v3/users/me");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer heygen-access-token");
      return Response.json({ data: { username: "owner" } });
    });

    const result = await heygenActionHandlers.get_current_user({}, { auth, fetcher });

    expect(result).toEqual({ username: "owner" });
  });
  it("submits a template with the idempotency key outside the body", async () => {
    const auth = createHeygenOAuthAuth("token", "Bearer");
    const result = await heygenActionHandlers.generate_template_video(
      { template_id: "abc", idempotency_key: "retry", variables: {} },
      {
        auth,
        fetcher: async (url, init) => {
          expect(String(url)).toBe("https://api.heygen.com/v3/templates/abc");
          expect(new Headers(init?.headers).get("idempotency-key")).toBe("retry");
          expect(JSON.parse(String(init?.body))).toEqual({ variables: {} });
          return Response.json({ data: { id: "v1", status: "pending" } });
        },
      },
    );
    expect(result).toMatchObject({ video_id: "v1", status: "pending" });
  });
});

it("validates an API key with v3 and keeps permission errors distinct from rejected keys", async () => {
  const auth = createHeygenApiKeyAuth("test");
  const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    expect(String(url)).toBe("https://api.heygen.com/v3/users/me");
    expect(new Headers(init?.headers).get("X-Api-Key")).toBe("test");
    return Response.json({ data: { username: "tester" } });
  });
  await expect(validateHeygenCredential(auth, { fetcher })).resolves.toMatchObject({
    profile: { accountId: "tester" },
  });
  for (const code of ["unauthorized", "workspace_denied"]) {
    await expect(
      heygenActionHandlers.get_current_user(
        {},
        { auth, fetcher: async () => Response.json({ error: { code } }, { status: 401 }) },
      ),
    ).rejects.toMatchObject({ code: code === "unauthorized" ? "authorization_failed" : "provider_error" });
  }
});
it("sends the full page token and defaults asset ownership to the current user", async () => {
  const auth = createHeygenApiKeyAuth("test");
  const output = await heygenActionHandlers.list_assets(
    { token: "a+b" },
    {
      auth,
      fetcher: async (url) => {
        const target = new URL(String(url));
        if (target.pathname === "/v3/users/me") return Response.json({ data: { username: "owner" } });
        expect(target.pathname).toBe("/v3/assets");
        expect(Object.fromEntries(target.searchParams)).toEqual({ username: "owner", token: "a+b" });
        return Response.json({ data: [], has_more: true, next_token: "next" });
      },
    },
  );
  expect(output).toEqual({ data: [], has_more: true, next_token: "next" });
});

it("uploads the downloaded file to v3 with OAuth and keeps credentials off the source request", async () => {
  const auth = createHeygenOAuthAuth("token", "Bearer");
  const source = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    expect(headers.has("authorization")).toBe(false);
    expect(headers.has("x-api-key")).toBe(false);
    return new Response("sample", { headers: { "content-type": "image/png" } });
  });
  vi.stubGlobal("fetch", source);
  try {
    const result = await heygenActionHandlers.upload_asset(
      { file_url: "https://93.184.216.34/image.png" },
      {
        auth,
        fetcher: async (url, init) => {
          expect(String(url)).toBe("https://api.heygen.com/v3/assets");
          expect(new Headers(init?.headers).get("authorization")).toBe("Bearer token");
          const form = await new Response(init?.body, { headers: init?.headers }).formData();
          const file = form.get("file");
          if (!(file instanceof File)) throw new Error("Expected an uploaded file");
          expect(file.name).toBe("image.png");
          expect(file.type).toBe("image/png");
          expect(await file.text()).toBe("sample");
          return Response.json({ data: { asset_id: "a1" } });
        },
      },
    );
    expect(source).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ asset_id: "a1" });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("preserves plain error messages from unsuccessful HeyGen responses", async () => {
  const auth = createHeygenApiKeyAuth("test");
  await expect(
    heygenActionHandlers.get_current_user(
      {},
      {
        auth,
        fetcher: async () => Response.json({ error: "Service unavailable" }, { status: 503 }),
      },
    ),
  ).rejects.toMatchObject({ message: "Service unavailable" });
});
