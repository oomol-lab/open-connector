import { adminHeaders, fetchJson, runtimeHeaders } from "./client.ts";

const baseUrl = process.env.ARGOCD_BASE_URL;
const token = process.env.ARGOCD_TOKEN;
const caCertificate = process.env.ARGOCD_CA_CERTIFICATE;
const application = process.env.ARGOCD_APPLICATION;
if (!baseUrl || !token) {
  console.log(
    "Skipping Argo CD example: set ARGOCD_BASE_URL and ARGOCD_TOKEN. Set ARGOCD_CA_CERTIFICATE when the server uses a private certificate authority, and ARGOCD_APPLICATION to inspect one application.",
  );
  process.exit(0);
}

await fetchJson("http://localhost:3000/api/connections/argocd", {
  method: "PUT",
  headers: adminHeaders({ "content-type": "application/json" }),
  body: JSON.stringify({ authType: "api_key", values: { apiKey: token, baseUrl, caCertificate } }),
});

const actions: { name: string; input: Record<string, unknown> }[] = [
  { name: "list_applications", input: { limit: 10 } },
  { name: "list_applications", input: { limit: 10, healthStatuses: ["Degraded", "Missing"] } },
];
if (application) {
  actions.push(
    { name: "get_application", input: { application } },
    { name: "get_application_diff", input: { application } },
    { name: "get_sync_windows", input: { application } },
  );
}
for (const action of actions) {
  const result = await fetchJson(`http://localhost:3000/v1/actions/argocd.${action.name}`, {
    method: "POST",
    headers: runtimeHeaders({ "content-type": "application/json" }),
    body: JSON.stringify({ input: action.input }),
  });
  console.log(action.name, JSON.stringify(result, null, 2));
}
