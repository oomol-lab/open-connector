import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "limrun_mcp";

const instanceIdSchema = (device: string): JsonSchema =>
  s.nonEmptyString(`ID of the ${device}, as returned by its create action or by list_instances.`);

const inactivityTimeoutSchema = s.nonEmptyString(
  "Terminate after this long without interaction, as a duration such as 3m or 1h. Defaults to the organization setting.",
);

const idempotencyKeySchema = s.nonEmptyString(
  "Unique key for this create. Retrying with the same key returns the same instance instead of creating another, which matters when a create may have timed out.",
);

const tunnelSchema = s.nonEmptyString(
  "Name of a private tunnel the organization runs, so the device can reach services in a private network. Creation fails when the tunnel does not exist or its connector is not running.",
);

const createdInstanceSchema = s.actionOutput(
  { instanceId: s.string("ID of the ready instance, to pass to the device actions.") },
  "The created instance.",
);

const transitFileOutputSchema = s.requiredObject("The image stored in the local transit file service.", {
  fileId: s.nonEmptyString("The local transit file identifier."),
  downloadUrl: s.url("The local URL used to download the image."),
  sizeBytes: s.integer("Image size in bytes."),
  name: s.string("Stored file name."),
  mimeType: s.string("Stored MIME type."),
});

/** What every device tool answers with: the tool's text and any screenshot it took. */
const deviceOutputSchema = (text: string): JsonSchema =>
  s.actionOutput(
    {
      text: s.string(text),
      images: s.array(
        "Screenshots returned by the device, in order.",
        s.requiredObject("One screenshot.", {
          mimeType: s.string("Image MIME type, image/jpeg or image/png."),
          file: s.nullable(transitFileOutputSchema),
          data: s.nullableString("The image as base64, only when no transit file storage is available to hold it."),
        }),
      ),
    },
    "The device's answer.",
  );

const recordingQualitySchema = s.integer("Recording quality from 5 to 10, for startRecording. Higher is larger.", {
  minimum: 5,
  maximum: 10,
});

const presignedUrlSchema = s.url(
  "URL to upload the finished recording to with an HTTP PUT, for stopRecording. Without it the recording stays on the device.",
);

const waitDurationSchema = s.nonNegativeInteger("How long to pause in milliseconds, for wait.");

const iosSelectorSchema = s.object(
  "Accessibility selector. Every field given must match the element.",
  {
    AXUniqueId: s.string("Unique accessibility ID from the element tree."),
    AXLabel: s.string("Exact accessibility label."),
    AXLabelContains: s.string("Text the accessibility label contains."),
    type: s.string("Element type, such as Button or TextField."),
    title: s.string("Exact element title."),
    titleContains: s.string("Text the element title contains."),
    AXValue: s.string("Exact accessibility value."),
  },
  { optional: ["AXUniqueId", "AXLabel", "AXLabelContains", "type", "title", "titleContains", "AXValue"] },
);

const iosActionKinds = [
  "tap",
  "tapElement",
  "setElementValue",
  "incrementElement",
  "decrementElement",
  "type",
  "pressKey",
  "scroll",
  "wait",
  "toggleKeyboard",
  "openUrl",
  "setOrientation",
  "touchDown",
  "touchMove",
  "touchUp",
  "keyDown",
  "keyUp",
  "buttonDown",
  "buttonUp",
  "deviceInfo",
  "startRecording",
  "stopRecording",
  "discoverStoreKitConfig",
  "clearStoreKitConfig",
  "softReset",
];

const iosActionSchema = s.object(
  "One step. kind selects the step; the other fields are the ones that kind reads.",
  {
    kind: s.stringEnum(
      "The step to perform. tap targets a selector, an axUniqueId or x and y. tapElement, setElementValue, incrementElement and decrementElement need a selector. touch*, key* and button* are raw down, move and up events for custom gestures.",
      iosActionKinds,
    ),
    selector: iosSelectorSchema,
    axUniqueId: s.string("Element ID from the element tree, as an alternative tap target."),
    x: s.number("X coordinate in screen points, for tap and touch steps."),
    y: s.number("Y coordinate in screen points, for tap and touch steps."),
    x2: s.number("X coordinate of a second finger, for two-finger touch steps."),
    y2: s.number("Y coordinate of a second finger, for two-finger touch steps."),
    screenWidth: s.number("Width of the coordinate space x and y are given in, when it is not the device's own."),
    screenHeight: s.number("Height of the coordinate space x and y are given in, when it is not the device's own."),
    text: s.string("Text to enter, for type and setElementValue."),
    pressEnter: s.boolean("Press Enter after typing, for type."),
    key: s.string("Key name such as enter, escape, backspace, an arrow key, a letter or a digit, for pressKey."),
    modifiers: s.array("Modifier keys to hold, for pressKey.", s.string("shift, command, control or option.")),
    scrollDirection: s.stringEnum("Direction to scroll, for scroll.", ["up", "down", "left", "right"]),
    scrollAmount: s.number("Distance to scroll in points, for scroll."),
    coordinate: s.array("Start point [x, y] of a scroll. Defaults to the screen center.", s.number("Coordinate."), {
      minItems: 2,
      maxItems: 2,
    }),
    momentum: s.number("Scroll speed and inertia from 0 to 1, for scroll.", { minimum: 0, maximum: 1 }),
    duration: waitDurationSchema,
    url: s.string("Web URL or deeplink to open, for openUrl."),
    orientation: s.stringEnum("Orientation to apply, for setOrientation.", ["Portrait", "Landscape"]),
    keyCode: s.integer("Raw key code, for keyDown and keyUp."),
    button: s.stringEnum("Simulator button, for buttonDown and buttonUp.", [
      "home",
      "lock",
      "side",
      "applePay",
      "softwareKeyboard",
    ]),
    quality: recordingQualitySchema,
    presignedUrl: presignedUrlSchema,
    strategy: s.stringEnum(
      "App reset strategy for softReset: data clears app data (default); full also clears caches, keychain and privacy grants.",
      ["data", "full"],
    ),
    bundleId: s.string("Bundle ID for discoverStoreKitConfig, clearStoreKitConfig, or softReset."),
    timeoutSeconds: s.positiveInteger("How long to keep looking for StoreKit products, for discoverStoreKitConfig."),
  },
  {
    required: ["kind"],
    allOf: [
      {
        if: {
          properties: { kind: { enum: ["discoverStoreKitConfig", "clearStoreKitConfig", "softReset"] } },
          required: ["kind"],
        },
        then: { required: ["bundleId"] },
      },
    ],
  },
);

const androidSelectorSchema = s.object(
  "UI hierarchy selector. Every field given must match the node. Field names are camelCase forms of the XML attributes.",
  {
    resourceId: s.string("The node's resource-id attribute."),
    text: s.string("The node's text attribute."),
    contentDesc: s.string("The node's content-desc attribute."),
    className: s.string("The node's class attribute."),
    packageName: s.string("The node's package attribute."),
    index: s.integer("The node's index attribute."),
    clickable: s.boolean("The node's clickable attribute."),
    enabled: s.boolean("The node's enabled attribute."),
    focused: s.boolean("The node's focused attribute."),
    boundsContains: s.object("Match any node whose bounds contain this point.", {
      x: s.number("X coordinate in pixels."),
      y: s.number("Y coordinate in pixels."),
    }),
  },
  {
    optional: [
      "resourceId",
      "text",
      "contentDesc",
      "className",
      "packageName",
      "index",
      "clickable",
      "enabled",
      "focused",
      "boundsContains",
    ],
  },
);

const androidActionSchema = s.object(
  "One step. kind selects the step; the other fields are the ones that kind reads.",
  {
    kind: s.stringEnum(
      "The step to perform. tap and setText target a selector or x and y. scrollElement scrolls inside the node its selector matches. findElement reports whether a selector matches without acting.",
      [
        "tap",
        "setText",
        "pressKey",
        "scrollScreen",
        "scrollElement",
        "findElement",
        "openUrl",
        "startRecording",
        "stopRecording",
        "wait",
      ],
    ),
    selector: androidSelectorSchema,
    x: s.number("X coordinate in pixels, as an alternative target for tap and setText."),
    y: s.number("Y coordinate in pixels, as an alternative target for tap and setText."),
    text: s.string("Text to set, for setText."),
    key: s.string("Key name such as enter, backspace, an arrow key or a letter, for pressKey."),
    modifiers: s.array("Modifier keys to hold, for pressKey.", s.string("Modifier such as shift.")),
    direction: s.stringEnum("Direction to scroll, for scrollScreen and scrollElement.", [
      "up",
      "down",
      "left",
      "right",
    ]),
    amount: s.number("Distance to scroll. The device picks a default when omitted."),
    limit: s.positiveInteger("Maximum number of matches to report, for findElement."),
    url: s.string("Web URL or deeplink to open, for openUrl."),
    quality: recordingQualitySchema,
    presignedUrl: presignedUrlSchema,
    duration: waitDurationSchema,
  },
  { required: ["kind"] },
);

const macosActionSchema = s.object(
  "One step. kind selects the step; the other fields are the ones that kind reads. Coordinates are pixels of the latest screenshot, from its top-left corner.",
  {
    kind: s.stringEnum("The step to perform.", [
      "tap",
      "typeText",
      "pressKey",
      "scroll",
      "drag",
      "openUrl",
      "startRecording",
      "stopRecording",
      "wait",
    ]),
    x: s.number("X coordinate, for tap, or the point to scroll at."),
    y: s.number("Y coordinate, for tap, or the point to scroll at."),
    button: s.stringEnum("Mouse button for tap. Defaults to left.", ["left", "right"]),
    text: s.string("Text to type into the focused field, for typeText."),
    key: s.string("Key name such as enter, tab, escape, backspace, up, f5 or a, for pressKey."),
    modifiers: s.array(
      "Modifier keys to hold, for pressKey. Use them for shortcuts, such as command with space.",
      s.stringEnum(["shift", "control", "option", "command"]),
    ),
    dx: s.number("Horizontal scroll in pixels, positive to the right, for scroll."),
    dy: s.number("Vertical scroll in pixels, positive downwards, for scroll."),
    fromX: s.number("Start X coordinate, for drag."),
    fromY: s.number("Start Y coordinate, for drag."),
    toX: s.number("End X coordinate, for drag."),
    toY: s.number("End Y coordinate, for drag."),
    durationMs: s.nonNegativeInteger("How long the drag takes in milliseconds."),
    url: s.string("URL or deeplink to open, for openUrl."),
    quality: recordingQualitySchema,
    presignedUrl: presignedUrlSchema,
    duration: waitDurationSchema,
  },
  { required: ["kind"] },
);

const launchModeSchema = s.stringEnum("What to do when the app is already running, for launchApp.", [
  "ForegroundIfRunning",
  "RelaunchIfRunning",
]);

const logLinesSchema = s.positiveInteger("Number of most recent log lines to return. Defaults to 200.");

const lifecycleActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "create_ios_simulator",
    operationType: "write",
    description:
      "Create a cloud iOS simulator and wait until it is ready. It is billed until it terminates, so delete it when done. Apps to pre-install must be simulator builds: a zip or tar.gz of the .app folder.",
    followUpActions: [`${service}.ios_screenshot_and_element_tree`, `${service}.delete_instance`],
    inputSchema: s.actionInput(
      {
        apps: s.array(
          "Apps to pre-install: asset names from list_apps, or public https URLs of app archives.",
          s.nonEmptyString("Asset name or archive URL."),
        ),
        inactivityTimeout: inactivityTimeoutSchema,
        idempotencyKey: idempotencyKeySchema,
        tunnel: tunnelSchema,
      },
      [],
      "Options for the new simulator. All are optional.",
    ),
    outputSchema: createdInstanceSchema,
  }),
  defineProviderAction(service, {
    name: "create_android_emulator",
    operationType: "write",
    description:
      "Create a cloud Android emulator and wait until it is ready. It is billed until it terminates, so delete it when done.",
    followUpActions: [`${service}.android_screenshot_and_element_tree`, `${service}.delete_instance`],
    inputSchema: s.actionInput(
      {
        apps: s.array(
          "Apps to pre-install: asset names from list_apps, or public https URLs of APKs.",
          s.nonEmptyString("Asset name or APK URL."),
        ),
        inactivityTimeout: inactivityTimeoutSchema,
        idempotencyKey: idempotencyKeySchema,
        tunnel: tunnelSchema,
      },
      [],
      "Options for the new emulator. All are optional.",
    ),
    outputSchema: createdInstanceSchema,
  }),
  defineProviderAction(service, {
    name: "create_macos_instance",
    operationType: "write",
    description:
      "Create a cloud macOS virtual machine and wait until it is ready. It is billed until it terminates, so delete it when done. macOS is enabled per organization, and creation fails with a message where it is not.",
    followUpActions: [`${service}.macos_screenshot`, `${service}.macos_run`, `${service}.delete_instance`],
    inputSchema: s.actionInput(
      { inactivityTimeout: inactivityTimeoutSchema, idempotencyKey: idempotencyKeySchema, tunnel: tunnelSchema },
      [],
      "Options for the new virtual machine. All are optional.",
    ),
    outputSchema: createdInstanceSchema,
  }),
  defineProviderAction(service, {
    name: "list_instances",
    operationType: "read",
    description:
      "List the organization's running iOS simulators, Android emulators and macOS virtual machines with their states. Build sandboxes are not included.",
    inputSchema: s.actionInput({}, [], "No input is required."),
    outputSchema: s.actionOutput(
      {
        instances: s.array(
          "Running instances.",
          s.requiredObject("One instance.", {
            instanceId: s.string("Instance ID; its prefix names the platform."),
            state: s.string("Lifecycle state, such as ready."),
          }),
        ),
        truncated: s.boolean("True when a platform has more than 50 running instances and the list is cut short."),
      },
      "Running instances in the organization.",
    ),
  }),
  defineProviderAction(service, {
    name: "get_instance_status",
    operationType: "read",
    description: "Get the lifecycle state of one instance, and the error message when it failed.",
    inputSchema: s.actionInput(
      { instanceId: instanceIdSchema("instance") },
      ["instanceId"],
      "Which instance to check.",
    ),
    outputSchema: s.object(
      "State of the instance.",
      {
        instanceId: s.string("Instance ID."),
        state: s.string("Lifecycle state, such as creating, ready or terminated."),
        errorMessage: s.string("Why the instance failed, when it did."),
      },
      { optional: ["errorMessage"] },
    ),
  }),
  defineProviderAction(service, {
    name: "delete_instance",
    operationType: "destructive",
    description:
      "Terminate an iOS simulator, Android emulator or macOS virtual machine and stop its billing. Anything unsaved on it is lost.",
    inputSchema: s.actionInput(
      { instanceId: instanceIdSchema("instance") },
      ["instanceId"],
      "Which instance to terminate.",
    ),
    outputSchema: s.actionOutput(
      {
        instanceId: s.string("ID of the terminated instance."),
        deleted: s.boolean("Whether the instance was terminated."),
      },
      "Confirmation of the termination.",
    ),
  }),
  defineProviderAction(service, {
    name: "list_apps",
    operationType: "read",
    description:
      "List the app assets available to install for a platform, including the shared Expo Go builds. The names are what the create actions take in apps and what install_app takes.",
    inputSchema: s.actionInput(
      { platform: s.stringEnum("Platform to list apps for.", ["ios", "android"]) },
      ["platform"],
      "Which platform to list apps for.",
    ),
    outputSchema: s.actionOutput(
      { apps: s.array("Asset names of installable apps.", s.string("Asset name.")) },
      "Installable apps.",
    ),
  }),
  defineProviderAction(service, {
    name: "install_app",
    operationType: "write",
    description:
      "Install an app from the organization's asset storage on a running instance. On iOS and macOS the app is also launched. Upload new builds with the limrun provider's upload_asset first.",
    inputSchema: s.actionInput(
      {
        instanceId: instanceIdSchema("running instance"),
        app: s.nonEmptyString("Asset name of the app, as listed by list_apps."),
      },
      ["instanceId", "app"],
      "Which app to install and where.",
    ),
    outputSchema: s.object(
      "The installed app.",
      {
        instanceId: s.string("Instance the app was installed on."),
        app: s.string("Asset name that was installed."),
        bundleId: s.string("Bundle or package identifier of the installed app, when known."),
      },
      { optional: ["bundleId"] },
    ),
  }),
  defineProviderAction(service, {
    name: "stream_device",
    operationType: "read",
    description:
      "Get a Limrun console link where a signed-in user can watch and control an iOS simulator or Android emulator live. macOS virtual machines have no live view; use macos_screenshot.",
    inputSchema: s.actionInput(
      { instanceId: instanceIdSchema("iOS simulator or Android emulator") },
      ["instanceId"],
      "Which device to open a live view for.",
    ),
    outputSchema: s.actionOutput(
      {
        instanceId: s.string("Instance the link opens."),
        consoleUrl: s.string("Console URL of the live view. It requires a Limrun sign-in."),
      },
      "Link to the live view.",
    ),
  }),
];

const iosActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "ios_screenshot_and_element_tree",
    operationType: "read",
    description:
      "Capture what an iOS simulator shows right now: a screenshot and the accessibility element tree as JSON, with each element's type, label, frame and tap coordinates. Call it before interacting; the tree may omit some visible elements.",
    followUpActions: [`${service}.ios_use`],
    inputSchema: s.actionInput(
      { instanceId: instanceIdSchema("iOS simulator") },
      ["instanceId"],
      "Which simulator to capture.",
    ),
    outputSchema: deviceOutputSchema("The accessibility element tree as a JSON array."),
  }),
  defineProviderAction(service, {
    name: "ios_use",
    operationType: "destructive",
    description:
      "Run a list of UI steps on an iOS simulator in order: taps, typing, key presses, scrolling, orientation, raw touch gestures, screen recording, StoreKit configuration cleanup and app data reset. Prefer selectors from the element tree over coordinates. It returns each step's result but no screenshot, so add a wait step when the screen needs time and then call ios_screenshot_and_element_tree.",
    followUpActions: [`${service}.ios_screenshot_and_element_tree`],
    inputSchema: s.actionInput(
      {
        instanceId: instanceIdSchema("iOS simulator"),
        actions: s.array(
          "Steps to perform, in order. Keep each list short; call again for longer flows.",
          iosActionSchema,
          {
            minItems: 1,
          },
        ),
      },
      ["instanceId", "actions"],
      "The simulator to drive and the steps to run.",
    ),
    outputSchema: deviceOutputSchema("One line per step with its outcome, including data such as device information."),
  }),
  defineProviderAction(service, {
    name: "ios_open_url",
    operationType: "write",
    description:
      "Open a URL on an iOS simulator: Safari for web pages, the owning app for deeplinks. The URL must be publicly reachable. An exp:// URL opens in Expo Go, which must have been installed when the simulator was created.",
    inputSchema: s.actionInput(
      { instanceId: instanceIdSchema("iOS simulator"), url: s.nonEmptyString("Web URL or deeplink to open.") },
      ["instanceId", "url"],
      "The simulator and the URL to open on it.",
    ),
    outputSchema: deviceOutputSchema("Confirmation that the URL was opened."),
  }),
  defineProviderAction(service, {
    name: "ios_app",
    operationType: "write",
    description:
      "List the apps installed on an iOS simulator, or launch or terminate one by bundle ID. It does not install apps.",
    inputSchema: s.actionInput(
      {
        instanceId: instanceIdSchema("iOS simulator"),
        action: s.object(
          "The app operation to perform.",
          {
            kind: s.stringEnum("listApps needs nothing more; launchApp and terminateApp need a bundleId.", [
              "listApps",
              "launchApp",
              "terminateApp",
            ]),
            bundleId: s.nonEmptyString("Bundle ID of the app, such as com.apple.mobilesafari."),
            mode: launchModeSchema,
          },
          { required: ["kind"] },
        ),
      },
      ["instanceId", "action"],
      "The simulator and the app operation.",
    ),
    outputSchema: deviceOutputSchema(
      "The installed apps with their bundle IDs, or the outcome of the launch or termination.",
    ),
  }),
  defineProviderAction(service, {
    name: "ios_logs",
    operationType: "read",
    description: "Fetch the most recent stdout and stderr lines of an app installed on an iOS simulator.",
    inputSchema: s.actionInput(
      {
        instanceId: instanceIdSchema("iOS simulator"),
        bundleId: s.nonEmptyString("Bundle ID of the app."),
        lines: logLinesSchema,
      },
      ["instanceId", "bundleId"],
      "The simulator and the app whose logs to read.",
    ),
    outputSchema: deviceOutputSchema("The log lines, or a note that the app logged nothing."),
  }),
];

const androidActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "android_screenshot_and_element_tree",
    operationType: "read",
    description:
      "Capture what an Android emulator shows right now: a screenshot and the UI hierarchy as XML, whose node attributes are what android_use selectors match. Call it before interacting.",
    followUpActions: [`${service}.android_use`],
    inputSchema: s.actionInput(
      { instanceId: instanceIdSchema("Android emulator") },
      ["instanceId"],
      "Which emulator to capture.",
    ),
    outputSchema: deviceOutputSchema("JSON with the UI hierarchy XML under xml."),
  }),
  defineProviderAction(service, {
    name: "android_use",
    operationType: "write",
    description:
      "Run a list of UI steps on an Android emulator in order: taps, text entry, key presses, scrolling, element lookup and screen recording. Prefer selectors from the UI hierarchy over coordinates. It returns each step's result and a screenshot taken afterwards, so add a wait step when the screen needs time to settle.",
    inputSchema: s.actionInput(
      {
        instanceId: instanceIdSchema("Android emulator"),
        actions: s.array("Steps to perform, in order. Call again for longer flows.", androidActionSchema, {
          minItems: 1,
        }),
      },
      ["instanceId", "actions"],
      "The emulator to drive and the steps to run.",
    ),
    outputSchema: deviceOutputSchema("One line per step with its outcome."),
  }),
  defineProviderAction(service, {
    name: "android_open_url",
    operationType: "write",
    description:
      "Open a web URL or deeplink on an Android emulator. An exp:// URL opens in Expo Go when it is installed.",
    inputSchema: s.actionInput(
      { instanceId: instanceIdSchema("Android emulator"), url: s.nonEmptyString("Web URL or deeplink to open.") },
      ["instanceId", "url"],
      "The emulator and the URL to open on it.",
    ),
    outputSchema: deviceOutputSchema("Confirmation that the URL was opened."),
  }),
];

const macosActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "macos_screenshot",
    operationType: "read",
    description:
      "Capture the screen of a macOS virtual machine. macOS exposes no element tree here, so read positions off the screenshot; its pixels are the coordinates macos_use takes.",
    followUpActions: [`${service}.macos_use`],
    inputSchema: s.actionInput(
      { instanceId: instanceIdSchema("macOS virtual machine") },
      ["instanceId"],
      "Which virtual machine to capture.",
    ),
    outputSchema: deviceOutputSchema("Empty for this action; the screenshot is in images."),
  }),
  defineProviderAction(service, {
    name: "macos_use",
    operationType: "write",
    description:
      "Run a list of mouse and keyboard steps on a macOS virtual machine's screen in order: clicks, typing, shortcuts, scrolling, drags and screen recording. It returns each step's result and a screenshot taken afterwards, so add a wait step when the screen needs time to settle.",
    inputSchema: s.actionInput(
      {
        instanceId: instanceIdSchema("macOS virtual machine"),
        actions: s.array("Steps to perform, in order.", macosActionSchema, { minItems: 1 }),
      },
      ["instanceId", "actions"],
      "The virtual machine to drive and the steps to run.",
    ),
    outputSchema: deviceOutputSchema("One line per step with its outcome."),
  }),
  defineProviderAction(service, {
    name: "macos_run",
    operationType: "destructive",
    description:
      "Run a shell command line on a macOS virtual machine as its logged-in user and return the exit code with stdout and stderr. It can change or delete anything on that machine, but cannot reach beyond it. Each output stream is cut to its last 30000 characters; start long-running servers in the background so the call returns.",
    inputSchema: s.actionInput(
      {
        instanceId: instanceIdSchema("macOS virtual machine"),
        command: s.nonEmptyString("Shell command line, run with the login shell, such as sw_vers && ls ~/Desktop."),
        cwd: s.nonEmptyString(
          "Working directory, relative to the user's home directory. Defaults to the home directory.",
        ),
        timeoutSeconds: s.integer("Seconds before the command is stopped. Defaults to 300.", {
          minimum: 1,
          maximum: 3600,
        }),
      },
      ["instanceId", "command"],
      "The virtual machine and the command to run on it.",
    ),
    outputSchema: s.actionOutput(
      {
        exitCode: s.integer("Exit code of the command."),
        succeeded: s.boolean("Whether the command exited with code 0."),
        output: s.string("The exit code line followed by the command's stdout and stderr."),
      },
      "Result of the command. A non-zero exit code is reported here, not as an error.",
    ),
  }),
  defineProviderAction(service, {
    name: "macos_open_url",
    operationType: "write",
    description: "Open a URL on a macOS virtual machine: Safari for web pages, the owning app for deeplinks.",
    inputSchema: s.actionInput(
      { instanceId: instanceIdSchema("macOS virtual machine"), url: s.nonEmptyString("Web URL or deeplink to open.") },
      ["instanceId", "url"],
      "The virtual machine and the URL to open on it.",
    ),
    outputSchema: deviceOutputSchema("Confirmation that the URL was opened."),
  }),
  defineProviderAction(service, {
    name: "macos_app",
    operationType: "write",
    description:
      "List the apps on a macOS virtual machine, or launch or terminate one. It does not install apps. An app launched here has its stdout and stderr available through macos_logs.",
    inputSchema: s.actionInput(
      {
        instanceId: instanceIdSchema("macOS virtual machine"),
        action: s.object(
          "The app operation to perform.",
          {
            kind: s.stringEnum("listApps needs nothing more; launchApp needs app; terminateApp needs bundleId.", [
              "listApps",
              "launchApp",
              "terminateApp",
            ]),
            app: s.nonEmptyString(
              "The app to launch, for launchApp: a bundle ID, an app name such as TextEdit, or a path to the .app.",
            ),
            bundleId: s.nonEmptyString("Bundle ID of the app to terminate, for terminateApp."),
            mode: launchModeSchema,
          },
          { required: ["kind"] },
        ),
      },
      ["instanceId", "action"],
      "The virtual machine and the app operation.",
    ),
    outputSchema: deviceOutputSchema("The apps with their bundle IDs, or the outcome of the launch or termination."),
  }),
  defineProviderAction(service, {
    name: "macos_logs",
    operationType: "read",
    description:
      "Fetch the most recent log lines of an app on a macOS virtual machine: its stdout and stderr when macos_app launched it, and its unified log messages from the past hour.",
    inputSchema: s.actionInput(
      {
        instanceId: instanceIdSchema("macOS virtual machine"),
        bundleId: s.nonEmptyString("Bundle ID of the app."),
        lines: logLinesSchema,
      },
      ["instanceId", "bundleId"],
      "The virtual machine and the app whose logs to read.",
    ),
    outputSchema: deviceOutputSchema("The log lines."),
  }),
];

const guidanceActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "get_agent_skill",
    operationType: "read",
    description:
      "Fetch a step-by-step procedure for a task these actions do not cover, such as building an app on a remote Xcode or Gradle sandbox, running Maestro or Detox tests, or minting scoped access tokens. The procedures use the lim CLI or the Limrun SDKs in the caller's own shell.",
    inputSchema: s.actionInput(
      {
        name: s.stringEnum("The procedure to fetch.", [
          "limrun-xcode",
          "limrun-gradle",
          "limrun-bazel",
          "limrun-xcode-bazel",
          "limrun-expo-development",
          "limrun-maestro-testing",
          "limrun-detox-testing",
          "limrun-access-tokens",
        ]),
      },
      ["name"],
      "Which procedure to fetch.",
    ),
    outputSchema: s.actionOutput(
      { name: s.string("Name of the procedure."), content: s.string("The procedure as Markdown.") },
      "The procedure.",
    ),
  }),
];

export const limrunMcpActions: readonly ActionDefinition[] = [
  ...lifecycleActions,
  ...iosActions,
  ...androidActions,
  ...macosActions,
  ...guidanceActions,
];
