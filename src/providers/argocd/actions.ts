import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "argocd";

const healthStatuses = ["Healthy", "Progressing", "Degraded", "Suspended", "Missing", "Unknown"];
const syncStatuses = ["Synced", "OutOfSync", "Unknown"];

const applicationFields = {
  application: s.string({
    description: "The application name.",
    minLength: 1,
    maxLength: 253,
    pattern: "^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$",
  }),
  appNamespace: s.optional(
    s.nonEmptyString(
      "The namespace holding the Application itself. Only needed for applications kept outside Argo CD's own namespace.",
    ),
  ),
  project: s.optional(
    s.nonEmptyString(
      "The project the application must belong to. An application in another project is treated as not found.",
    ),
  ),
};

function applicationInput(properties: Record<string, JsonSchema> = {}): JsonSchema {
  return s.requiredObject("The application to act on.", { ...applicationFields, ...properties });
}

const resourceGroup = s.optional(
  s.string("The API group, such as apps. Omit for core resources such as Pod and Service."),
);
const resourceKind = s.nonEmptyString("The resource kind, such as Deployment or Pod.");
const resourceNamespace = s.optional(
  s.nonEmptyString("The namespace holding the resource. Omit for cluster-scoped resources."),
);
const resourceName = s.nonEmptyString("The resource name.");

const actionTargetInput = s.requiredObject("The resource, as get_application or get_resource_tree reports it.", {
  group: resourceGroup,
  version: s.nonEmptyString("The API version, such as v1."),
  kind: resourceKind,
  namespace: resourceNamespace,
  name: resourceName,
});

const resourceFields = {
  group: s.string("The API group, empty for core resources."),
  kind: s.string("The resource kind."),
  namespace: s.nullableString("The namespace holding the resource, or null when it is cluster-scoped."),
  name: s.string("The resource name."),
};

const healthFields = {
  healthStatus: s.nullableString(`The health: ${healthStatuses.join(", ")}. Null when Argo CD does not assess it.`),
  healthMessage: s.nullableString("Why the health is what it is, when Argo CD explains it."),
};

function revisionsOutput(description: string): JsonSchema {
  return s.array(
    `${description} One per source, in source order: a commit SHA for Git or a chart version for Helm.`,
    s.string(),
  );
}

const applicationSummaryFields = {
  name: s.string("The application name."),
  namespace: s.nullableString("The namespace holding the Application itself."),
  project: s.nullableString("The project the application belongs to."),
  labels: s.record("Labels on the application.", s.string()),
  sources: s.array(
    "Where the manifests come from.",
    s.actionOutput(
      {
        repoURL: s.string("The Git, Helm or OCI repository URL."),
        path: s.nullableString("The directory inside a Git repository."),
        chart: s.nullableString("The chart name for a Helm repository."),
        targetRevision: s.nullableString("The branch, tag, commit or chart version being tracked."),
      },
      "One manifest source.",
    ),
  ),
  destination: s.actionOutput(
    {
      server: s.nullableString("The cluster API server URL, when the cluster is selected by URL."),
      name: s.nullableString("The cluster name, when the cluster is selected by name."),
      namespace: s.nullableString("The default namespace for the application's resources."),
    },
    "The cluster and namespace the application deploys to.",
  ),
  autoSync: s.boolean("Whether Argo CD syncs this application by itself. Rollback is refused while it does."),
  syncStatus: s.nullableString(`Whether the cluster matches the source: ${syncStatuses.join(", ")}.`),
  ...healthFields,
  healthChangedAt: s.nullableString("When the health last changed."),
  operationInProgress: s.boolean("Whether a sync or rollback is requested or running."),
  images: s.array("The container images the application runs.", s.string()),
};

export const applicationSummaryOutput: JsonSchema = s.actionOutput(applicationSummaryFields, "The application.");

export const lastOperationOutput: JsonSchema = s.nullable(
  s.actionOutput(
    {
      phase: s.nullableString("The outcome so far: Running, Succeeded, Failed, Error or Terminating."),
      message: s.nullableString("What happened, including the error when the operation failed."),
      dryRun: s.boolean("Whether this only previewed changes. A dry run that succeeds has deployed nothing."),
      startedAt: s.nullableString("When the operation started."),
      finishedAt: s.nullableString("When the operation finished."),
      initiatedBy: s.nullableString("The user who started the operation, or null for automated sync."),
      revisions: revisionsOutput("The source revisions being deployed."),
      failedResources: s.array(
        "The resources and hooks that failed.",
        s.actionOutput(
          { ...resourceFields, message: s.nullableString("Why the resource failed.") },
          "One failed resource.",
        ),
      ),
    },
    "The current or most recent sync or rollback, or null when there is none or one has not started yet.",
  ),
);

const applicationDetailOutput = s.actionOutput(
  {
    ...applicationSummaryFields,
    comparedRevisions: revisionsOutput(
      "The latest source revisions the cluster was compared with, which are deployed only when syncStatus is Synced.",
    ),
    deployedRevisions: revisionsOutput("The source revisions last deployed."),
    conditions: s.array(
      "Warnings and errors about the application, such as ComparisonError or InvalidSpecError.",
      s.actionOutput(
        {
          type: s.string("The condition type."),
          message: s.nullableString("The explanation."),
          lastTransitionTime: s.nullableString("When the condition was last observed."),
        },
        "One condition.",
      ),
    ),
    lastOperation: lastOperationOutput,
    history: s.array(
      "Past deployments that can be rolled back to, newest first.",
      s.actionOutput(
        {
          id: s.integer("The history ID to pass to rollback_application."),
          revisions: revisionsOutput("The source revisions deployed."),
          deployedAt: s.nullableString("When the deployment finished."),
          initiatedBy: s.nullableString("The user who deployed it, or null for automated sync."),
        },
        "One past deployment.",
      ),
    ),
    resources: s.array(
      "The resources the application manages directly. Use get_resource_tree for their pods.",
      s.actionOutput(
        {
          ...resourceFields,
          version: s.string("The API version."),
          syncStatus: s.nullableString("Whether this resource matches the source."),
          ...healthFields,
          requiresPruning: s.boolean("Whether the resource is gone from the source but still in the cluster."),
        },
        "One managed resource.",
      ),
    ),
  },
  "The application.",
);

const eventOutput = s.actionOutput(
  {
    type: s.nullableString("The event type: Normal or Warning."),
    reason: s.nullableString("A short machine-readable reason, such as BackOff or OperationCompleted."),
    message: s.nullableString("What happened."),
    count: s.nullableInteger("How many times the event repeated."),
    firstTimestamp: s.nullableString("When the event was first seen."),
    lastTimestamp: s.nullableString("When the event was last seen."),
    source: s.nullableString("The component that reported the event."),
    involvedObject: s.actionOutput(
      {
        kind: s.nullableString("The kind of resource the event is about."),
        namespace: s.nullableString("The namespace of the resource the event is about."),
        name: s.nullableString("The name of the resource the event is about."),
      },
      "The resource the event is about.",
    ),
  },
  "One event.",
);

const syncWindowsOutput = s.array(
  s.actionOutput(
    {
      kind: s.nullableString("Whether the window allows or denies syncs: allow or deny."),
      schedule: s.nullableString("When the window opens, as a cron expression."),
      duration: s.nullableString("How long the window stays open, such as 1h."),
      manualSync: s.boolean("Whether manual syncs are still allowed while the window would block automated ones."),
    },
    "One sync window.",
  ),
);

export const argocdActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_applications",
    operationType: "read",
    description:
      "List applications with their health, sync status and container images. Filter by health or sync status to find what needs attention.",
    inputSchema: s.actionInput({
      projects: s.stringArray("Only include applications in these projects.", { minItems: 1 }),
      selector: s.nonEmptyString("Only include applications matching this label selector, such as tier=web."),
      repo: s.nonEmptyString("Only include applications deployed from this repository URL."),
      appNamespace: s.nonEmptyString("Only include applications kept in this namespace."),
      healthStatuses: s.array(
        "Only include applications with one of these health statuses.",
        s.stringEnum(healthStatuses),
        {
          minItems: 1,
        },
      ),
      syncStatuses: s.array("Only include applications with one of these sync statuses.", s.stringEnum(syncStatuses), {
        minItems: 1,
      }),
      limit: s.positiveInteger("The maximum number of applications to return.", { maximum: 1000, default: 100 }),
    }),
    outputSchema: s.actionOutput({
      applications: s.array("The matching applications, sorted by name.", applicationSummaryOutput),
      total: s.integer("How many applications matched. More than returned means limit cut the list short."),
    }),
    providerPermissions: ["applications:get"],
    followUpActions: ["argocd.get_application"],
  }),
  defineProviderAction(service, {
    name: "get_application",
    operationType: "read",
    description:
      "Get one application's health, sync status, errors, managed resources, deployment history and the result of its last sync. After starting a sync or rollback, call this until operationInProgress is false, then read lastOperation; the statuses can take a few more seconds to catch up.",
    inputSchema: applicationInput(),
    outputSchema: s.actionOutput({ application: applicationDetailOutput }),
    providerPermissions: ["applications:get"],
    followUpActions: ["argocd.get_resource_tree", "argocd.get_application_diff", "argocd.sync_application"],
  }),
  defineProviderAction(service, {
    name: "get_resource_tree",
    operationType: "read",
    description:
      "List every resource under an application, including the ReplicaSets and pods its workloads create, with their health. Use it to find which pod is failing.",
    inputSchema: applicationInput({
      kinds: s.optional(s.stringArray("Only include these resource kinds, such as Pod.", { minItems: 1 })),
      healthStatuses: s.optional(
        s.array("Only include resources with one of these health statuses.", s.stringEnum(healthStatuses), {
          minItems: 1,
        }),
      ),
    }),
    outputSchema: s.actionOutput({
      resources: s.array(
        "The matching resources.",
        s.actionOutput(
          {
            ...resourceFields,
            version: s.string("The API version."),
            uid: s.nullableString("The cluster-assigned identifier, or null when the resource does not exist yet."),
            ...healthFields,
            info: s.record("Extra status, such as a pod's Status Reason and ready Containers.", s.string()),
            images: s.array("The container images the resource runs.", s.string()),
            createdAt: s.nullableString("When the resource was created."),
            parents: s.array(
              "The resources that created this one.",
              s.actionOutput(resourceFields, "One parent resource."),
            ),
          },
          "One resource.",
        ),
      ),
    }),
    providerPermissions: ["applications:get"],
    followUpActions: ["argocd.list_application_events", "argocd.get_application_logs", "argocd.list_resource_actions"],
  }),
  defineProviderAction(service, {
    name: "get_application_diff",
    operationType: "read",
    description:
      "Show how the cluster differs from what the source asks for, field by field. Argo CD hides Secret values. Returns no resources when everything matches.",
    inputSchema: applicationInput({
      resource: s.optional(
        s.requiredObject("Only compare resources matching every field given here.", {
          group: s.optional(s.nonEmptyString("The API group, such as apps.")),
          kind: s.optional(resourceKind),
          namespace: s.optional(s.nonEmptyString("The namespace holding the resource.")),
          name: s.optional(resourceName),
        }),
      ),
    }),
    outputSchema: s.actionOutput({
      resources: s.array(
        "The resources that differ.",
        s.actionOutput(
          {
            ...resourceFields,
            change: s.stringEnum(
              "modified when fields differ, missing when a sync would create the resource, or extra when the source no longer has it.",
              ["modified", "missing", "extra"],
            ),
            differences: s.array(
              "The fields that differ. Empty for missing and extra resources.",
              s.actionOutput(
                {
                  path: s.string("The field, as a JSON Pointer such as /spec/replicas."),
                  live: s.unknown("The value in the cluster, or null when the field is absent."),
                  desired: s.unknown("The value after a sync, or null when the field would be removed."),
                },
                "One differing field.",
              ),
            ),
          },
          "One differing resource.",
        ),
      ),
      compared: s.integer("How many resources were compared."),
    }),
    providerPermissions: ["applications:get"],
    followUpActions: ["argocd.sync_application"],
  }),
  defineProviderAction(service, {
    name: "list_application_events",
    operationType: "read",
    description:
      "List recent events. Without resource, these are the application's own events, such as syncs and health changes. Pass a resource to see its cluster events, such as a pod's image pull errors and failed probes.",
    inputSchema: applicationInput({
      resource: s.optional(
        s.requiredObject("The resource, as get_resource_tree reports it.", {
          namespace: resourceNamespace,
          name: resourceName,
          uid: s.nonEmptyString("The resource's uid."),
        }),
      ),
    }),
    outputSchema: s.actionOutput({ events: s.array("The events.", eventOutput) }),
    providerPermissions: ["applications:get"],
  }),
  defineProviderAction(service, {
    name: "get_application_logs",
    operationType: "read",
    description:
      "Read recent log lines from an application's pods, merged in time order. Pass a resource to read one pod, or every pod under a workload such as a Deployment.",
    inputSchema: applicationInput({
      resource: s.optional(
        s.requiredObject("The pod, or the workload whose pods to read.", {
          group: resourceGroup,
          kind: resourceKind,
          namespace: s.optional(s.nonEmptyString("The namespace holding the resource.")),
          name: resourceName,
        }),
      ),
      container: s.optional(
        s.nonEmptyString("The container to read. Required when a pod runs more than one container."),
      ),
      tailLines: s.optional(
        s.positiveInteger("How many lines to read from the end of each pod's log.", { maximum: 2000, default: 100 }),
      ),
      sinceSeconds: s.optional(s.positiveInteger("Only read lines written in the last this many seconds.")),
      previous: s.optional(s.boolean("Read the previous, terminated container, to see why it crashed.")),
      filter: s.optional(
        s.nonEmptyString("Only return lines containing this text, ignoring case. Searches only the lines read."),
      ),
    }),
    outputSchema: s.actionOutput({
      lines: s.array(
        "The log lines, oldest first.",
        s.actionOutput(
          {
            podName: s.string("The pod that wrote the line."),
            timestamp: s.nullableString("When the line was written."),
            content: s.string("The line."),
          },
          "One log line.",
        ),
      ),
      errors: s.array("Why some pods' logs could not be read, such as a container that has not started.", s.string()),
    }),
    providerPermissions: ["applications:get", "logs:get"],
  }),
  defineProviderAction(service, {
    name: "get_revision_metadata",
    operationType: "read",
    description:
      "Get the author, date and commit message of a Git revision an application deployed, to see who shipped what.",
    inputSchema: applicationInput({
      revision: s.nonEmptyString(
        "The full commit SHA, such as one of deployedRevisions from get_application. Branch names and Helm chart versions are not accepted.",
      ),
      sourceIndex: s.optional(
        s.nonNegativeInteger(
          "Which source the revision belongs to, counting from 0. Needed only for multiple sources.",
        ),
      ),
      historyId: s.optional(
        s.nonNegativeInteger(
          "The history ID the revision was deployed under. Needed only if the application's sources changed since.",
        ),
      ),
    }),
    outputSchema: s.actionOutput({
      author: s.nullableString("Who wrote the commit, usually a name and email."),
      date: s.nullableString("When the commit was written."),
      message: s.nullableString("The commit message."),
      tags: s.array("The tags on the commit.", s.string()),
    }),
    providerPermissions: ["applications:get"],
  }),
  defineProviderAction(service, {
    name: "get_sync_windows",
    operationType: "read",
    description: "Check whether a sync is allowed right now, and which sync windows (deploy freezes) apply.",
    inputSchema: applicationInput(),
    outputSchema: s.actionOutput({
      canSync: s.boolean("Whether a manual sync is allowed right now."),
      activeWindows: s.describe(syncWindowsOutput, "The sync windows open right now."),
      assignedWindows: s.describe(syncWindowsOutput, "Every sync window that applies to the application."),
    }),
    providerPermissions: ["applications:get"],
  }),
  defineProviderAction(service, {
    name: "list_resource_actions",
    operationType: "read",
    description:
      "List what can be run on one resource, such as restart or scale on a Deployment, or promote-full and abort on an Argo Rollout.",
    inputSchema: applicationInput({ resource: actionTargetInput }),
    outputSchema: s.actionOutput({
      actions: s.array(
        "The actions the resource offers.",
        s.actionOutput(
          {
            name: s.string("The action name to pass to run_resource_action."),
            available: s.boolean("Whether the action can run in the resource's current state."),
            parameters: s.array("The parameters the action needs.", s.string()),
          },
          "One action.",
        ),
      ),
    }),
    providerPermissions: ["applications:get"],
    followUpActions: ["argocd.run_resource_action"],
  }),
  defineProviderAction(service, {
    name: "refresh_application",
    operationType: "write",
    description:
      "Compare an application with its source now instead of waiting for the next check, and return the result. An application with auto-sync may deploy new commits it finds.",
    inputSchema: applicationInput({
      hard: s.optional(s.boolean("Also discard cached manifests and regenerate them, which is slower.")),
    }),
    outputSchema: s.actionOutput({ application: applicationDetailOutput }),
    providerPermissions: ["applications:get"],
    followUpActions: ["argocd.get_application_diff", "argocd.sync_application"],
  }),
  defineProviderAction(service, {
    name: "sync_application",
    operationType: "write",
    description:
      "Start deploying an application from its source. Resources removed from the source are left in place. Set dryRun to preview. The sync runs in the background: call get_application until operationInProgress is false.",
    inputSchema: applicationInput({
      revision: s.optional(
        s.nonEmptyString(
          "Deploy this branch, tag, commit or chart version instead of the tracked one. Only for an application with one source, and refused while auto-sync is on.",
        ),
      ),
      sourceRevisions: s.optional(
        s.array(
          "Deploy these revisions instead of the tracked ones, for an application with multiple sources.",
          s.requiredObject("One source's revision.", {
            position: s.positiveInteger("Which source, counting from 1."),
            revision: s.nonEmptyString("The branch, tag, commit or chart version to deploy."),
          }),
          { minItems: 1 },
        ),
      ),
      resources: s.optional(
        s.array(
          "Sync only these resources. A partial sync is not added to the deployment history.",
          s.requiredObject("One resource to sync.", {
            group: resourceGroup,
            kind: resourceKind,
            namespace: resourceNamespace,
            name: resourceName,
          }),
          { minItems: 1 },
        ),
      ),
      dryRun: s.optional(s.boolean("Preview the sync without changing the cluster.")),
    }),
    outputSchema: s.actionOutput({ application: applicationSummaryOutput }),
    providerPermissions: ["applications:get", "applications:sync"],
    followUpActions: ["argocd.get_application"],
    asyncLifecycle: {
      startActionId: "argocd.sync_application",
      statusActionId: "argocd.get_application",
      cancelActionId: "argocd.terminate_operation",
    },
  }),
  defineProviderAction(service, {
    name: "rollback_application",
    operationType: "write",
    description:
      "Start returning an application to an earlier deployment from its history. Argo CD refuses this while auto-sync is on; revert the change in Git instead. Resources added since are left in place. Call get_application until operationInProgress is false.",
    inputSchema: applicationInput({
      historyId: s.nonNegativeInteger("The ID of the deployment to return to, from get_application's history."),
      dryRun: s.optional(s.boolean("Preview the rollback without changing the cluster.")),
    }),
    outputSchema: s.actionOutput({ application: applicationSummaryOutput }),
    providerPermissions: ["applications:get", "applications:sync"],
    followUpActions: ["argocd.get_application"],
    asyncLifecycle: {
      startActionId: "argocd.rollback_application",
      statusActionId: "argocd.get_application",
      cancelActionId: "argocd.terminate_operation",
    },
  }),
  defineProviderAction(service, {
    name: "terminate_operation",
    operationType: "destructive",
    description: "Stop an application's running sync or rollback. Changes already applied are not undone.",
    inputSchema: applicationInput(),
    outputSchema: s.actionOutput({
      application: s.string("The application name."),
      terminationRequested: s.boolean("Whether Argo CD accepted the request to stop."),
    }),
    providerPermissions: ["applications:get", "applications:sync"],
    followUpActions: ["argocd.get_application"],
  }),
  defineProviderAction(service, {
    name: "run_resource_action",
    operationType: "destructive",
    description:
      "Run an action on one resource, such as restarting a Deployment or promoting or aborting an Argo Rollout. Call list_resource_actions first to see what is available. With self-healing on, Argo CD may revert changes such as scale.",
    inputSchema: applicationInput({
      resource: actionTargetInput,
      action: s.nonEmptyString("The action name, from list_resource_actions."),
      parameters: s.optional(s.record('Values for the action\'s parameters, such as { "replicas": "3" }.', s.string())),
    }),
    outputSchema: s.actionOutput({
      application: s.string("The application name."),
      action: s.string("The action that ran."),
      completed: s.boolean("Whether Argo CD ran the action."),
    }),
    providerPermissions: ["applications:get", "applications:action"],
    followUpActions: ["argocd.get_resource_tree"],
  }),
];
