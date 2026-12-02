export const persistiqRoutes: Record<
  string,
  {
    method: string;
    path: string;
  }
> = {
  list_leads: { method: "GET", path: "leads" },
  get_lead: { method: "GET", path: "leads/{id}" },
  create_lead: { method: "POST", path: "leads" },
  update_lead: { method: "PATCH", path: "leads/{id}" },
  list_lead_fields: { method: "GET", path: "lead_fields" },
  list_lead_statuses: { method: "GET", path: "lead_statuses" },
  list_users: { method: "GET", path: "users" },
  list_tags: { method: "GET", path: "tags" },
  list_campaigns: { method: "GET", path: "campaigns" },
  list_events: { method: "GET", path: "events" },
};
