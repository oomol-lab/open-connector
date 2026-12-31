import type { ActionRunner } from "../actions/action-runner.ts";
import type { RunLogCaller, RunLogListInput } from "../storage/runtime-store.ts";
import type { Context } from "hono";

import { Hono } from "hono";
import { optionalString } from "../../core/cast.ts";
import { isScope } from "../../core/scope.ts";
import { runLogCalendar } from "../actions/run-log-calendar.ts";
import { decodeRunLogCursor } from "../storage/runtime-store.ts";
import { jsonError } from "./http-utils.ts";

interface RunLogRoutesOptions {
  actions: ActionRunner;
}

type RunLogListQuery =
  | {
      ok: true;
      input: RunLogListInput;
    }
  | {
      ok: false;
      message: string;
    };

function isRunLogCaller(value: string): value is RunLogCaller {
  return value === "http" || value === "mcp" || value === "web";
}

function readRunLogListInput(context: Context): RunLogListQuery {
  const rawLimit = optionalString(context.req.query("limit"));
  const limit = rawLimit === undefined ? 50 : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    return { ok: false, message: "limit must be an integer between 1 and 100." };
  }

  const cursor = optionalString(context.req.query("cursor"));
  if (cursor !== undefined) {
    try {
      decodeRunLogCursor(cursor);
    } catch {
      return { ok: false, message: "cursor is invalid." };
    }
  }

  const input: RunLogListInput = { limit };
  if (cursor !== undefined) {
    input.cursor = cursor;
  }
  const service = optionalString(context.req.query("service"));
  if (service !== undefined) {
    input.service = service;
  }
  const actionId = optionalString(context.req.query("actionId"));
  if (actionId !== undefined) {
    if (actionId.length > 256) {
      return { ok: false, message: "actionId must be at most 256 characters." };
    }
    input.actionId = actionId;
  }
  const caller = optionalString(context.req.query("caller"));
  if (caller !== undefined) {
    if (!isRunLogCaller(caller)) {
      return { ok: false, message: "caller must be one of http, mcp, or web." };
    }
    input.caller = caller;
  }
  const scope = optionalString(context.req.query("scope"));
  if (scope !== undefined) {
    if (!isScope(scope)) {
      return { ok: false, message: "scope is invalid." };
    }
    input.scope = scope;
  }
  const ok = optionalString(context.req.query("ok"));
  if (ok !== undefined) {
    if (ok !== "true" && ok !== "false") {
      return { ok: false, message: "ok must be true or false." };
    }
    input.ok = ok === "true";
  }

  return { ok: true, input };
}

/** Action execution run log query and inspection routes. */
export function createRunLogRoutes({ actions }: RunLogRoutesOptions): Hono {
  const app = new Hono();

  app.get("/runs", async (context) => {
    const query = readRunLogListInput(context);
    if (!query.ok) {
      return jsonError(context, 400, "invalid_input", query.message);
    }

    return context.json(await actions.listRuns(query.input));
  });

  /** Remove every run of one scope, for example when a tenant is offboarded. A scope is required. */
  app.delete("/runs", async (context) => {
    const scope = context.req.query("scope");
    if (!isScope(scope)) {
      return jsonError(context, 400, "invalid_input", "scope is required.");
    }
    return context.json({ scope, deleted: await actions.deleteRunsByScope(scope) });
  });

  app.get("/runs/stats", async (context) => {
    const days = Number(context.req.query("days") ?? 30);
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      return jsonError(context, 400, "invalid_input", "days must be an integer between 1 and 365.");
    }
    const scope = context.req.query("scope");
    if (scope !== undefined && !isScope(scope)) {
      return jsonError(context, 400, "invalid_input", "scope is invalid.");
    }
    const timeZone = context.req.query("timeZone") ?? "UTC";
    let calendar;
    try {
      calendar = runLogCalendar(days, timeZone);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return jsonError(context, 400, "invalid_input", "timeZone is invalid.");
    }
    return context.json(await actions.runStats({ days: calendar, scope }));
  });

  app.get("/runs/:id", async (context) => {
    const id = context.req.param("id");
    const run = await actions.getRun(id);
    return run ? context.json(run) : jsonError(context, 404, "run_not_found", `Run not found: ${id}.`);
  });

  return app;
}
