export const tripo3dModels = ["h3.5", "p2"] as const;

export type Tripo3dModel = (typeof tripo3dModels)[number];

export const tripo3dGenerationModes = ["text_to_3d", "image_to_3d", "multiview_to_3d"] as const;

export type Tripo3dGenerationMode = (typeof tripo3dGenerationModes)[number];

export const tripo3dQueueFamilies = ["h3.5", "p2", "tripo"] as const;

export type Tripo3dQueueFamily = (typeof tripo3dQueueFamilies)[number];

export const tripo3dTextureQualities = ["fast", "standard", "detailed", "extreme"] as const;

export type Tripo3dTextureQuality = (typeof tripo3dTextureQualities)[number];

export const tripo3dH35TextureQualities = ["standard", "detailed", "extreme"] as const;

export type Tripo3dH35TextureQuality = (typeof tripo3dH35TextureQualities)[number];

export const tripo3dGeometryQualities = ["standard", "detailed"] as const;

export type Tripo3dGeometryQuality = (typeof tripo3dGeometryQualities)[number];

export const tripo3dTextureAlignments = ["original_image", "geometry"] as const;

export type Tripo3dTextureAlignment = (typeof tripo3dTextureAlignments)[number];

export const tripo3dOrientations = ["default", "align_image"] as const;

export type Tripo3dOrientation = (typeof tripo3dOrientations)[number];

export const tripo3dExportOrientations = ["+x", "-x", "-y", "+y"] as const;

export type Tripo3dExportOrientation = (typeof tripo3dExportOrientations)[number];

export const tripo3dTextureVersions = ["v3.5-20260815", "v3.0-20250812", "v2.5-20250123"] as const;

export type Tripo3dTextureVersion = (typeof tripo3dTextureVersions)[number];

export interface Tripo3dGenerationSubmitInput {
  model?: Tripo3dModel;
  mode?: Tripo3dGenerationMode;
  prompt?: string;
  negativePrompt?: string;
  imageUrl?: string;
  imageUrls?: string[];
  faceLimit?: number;
  texture?: boolean;
  pbr?: boolean;
  textureQuality?: Tripo3dTextureQuality;
  geometryQuality?: Tripo3dGeometryQuality;
  textureAlignment?: Tripo3dTextureAlignment;
  orientation?: Tripo3dOrientation;
  autoSize?: boolean;
  upscale?: boolean;
  modelSeed?: number;
  imageSeed?: number;
  textureSeed?: number;
  delight?: boolean;
  quad?: boolean;
  exportUv?: boolean;
  exportOrientation?: Tripo3dExportOrientation;
  textureVersion?: Tripo3dTextureVersion;
  enableSafetyChecker?: boolean;
}

export interface Tripo3dRemeshSubmitInput {
  meshUrl?: string;
  quad?: boolean;
  faceLimit?: number;
  bake?: boolean;
  partNames?: string[];
}

export interface Tripo3dSegmentSubmitInput {
  meshUrl?: string;
}

export interface Tripo3dIssue {
  path: Array<string | number>;
  message: string;
}

function hasNonEmptyText(value: string | undefined): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function isHttpUrl(value: string): boolean {
  if (value.trim() !== value || value.length === 0) {
    return false;
  }

  try {
    const parsed = new URL(value);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function validateUrlField(value: string | undefined, field: string, issues: Tripo3dIssue[]): void {
  if (value !== undefined && !isHttpUrl(value)) {
    issues.push({
      path: [field],
      message: `${field} must be a valid http(s) URL`,
    });
  }
}

function validateUrlArrayField(
  values: string[] | undefined,
  field: string,
  minItems: number,
  maxItems: number,
  issues: Tripo3dIssue[],
): void {
  if (values === undefined) {
    return;
  }

  if (values.length < minItems || values.length > maxItems) {
    issues.push({
      path: [field],
      message: `${field} must contain between ${minItems} and ${maxItems} items`,
    });
    return;
  }

  for (let index = 0; index < values.length; index += 1) {
    if (!isHttpUrl(values[index]!)) {
      issues.push({
        path: [field, index],
        message: `${field}[${index}] must be a valid http(s) URL`,
      });
    }
  }
}

function rejectUnsupportedFields(
  fields: Array<[key: string, value: unknown]>,
  reason: string,
  issues: Tripo3dIssue[],
): void {
  for (const [key, value] of fields) {
    if (value !== undefined) {
      issues.push({
        path: [key],
        message: `${key} is ${reason}`,
      });
    }
  }
}

/**
 * Resolve the target Tripo3D model family, defaulting to H3.5 when omitted.
 */
export function resolveTripo3dModel(input: Tripo3dGenerationSubmitInput): Tripo3dModel {
  return input.model ?? "h3.5";
}

/**
 * Resolve the generation mode from explicit input or provided media fields.
 */
export function resolveTripo3dGenerationMode(input: Tripo3dGenerationSubmitInput): Tripo3dGenerationMode {
  if (input.mode !== undefined) {
    return input.mode;
  }
  if (input.imageUrl !== undefined) {
    return "image_to_3d";
  }
  if (input.imageUrls !== undefined) {
    return "multiview_to_3d";
  }
  return "text_to_3d";
}

/**
 * Encode an opaque task handle carrying the queue family prefix for stateless polling.
 */
export function encodeTripo3dTaskId(family: Tripo3dQueueFamily, requestId: string): string {
  return `${family}:${requestId}`;
}

/**
 * Decode an opaque Tripo3D task handle into its queue family and upstream request ID.
 */
export function parseTripo3dTaskId(taskId: string): { family: Tripo3dQueueFamily; requestId: string } | undefined {
  const separator = taskId.indexOf(":");
  if (separator <= 0) {
    return undefined;
  }
  const rawFamily = taskId.slice(0, separator);
  const family = tripo3dQueueFamilies.find((item) => item === rawFamily);
  const rawRequestId = taskId.slice(separator + 1);
  if (!family || !rawRequestId || rawRequestId.trim() !== rawRequestId) {
    return undefined;
  }
  return { family, requestId: rawRequestId };
}

/**
 * Validate cross-field rules and parameter ranges for submit_3d_generation.
 */
export function collectTripo3dGenerationIssues(input: Tripo3dGenerationSubmitInput): Tripo3dIssue[] {
  const issues: Tripo3dIssue[] = [];

  validateUrlField(input.imageUrl, "imageUrl", issues);
  validateUrlArrayField(input.imageUrls, "imageUrls", 2, 4, issues);

  const model = resolveTripo3dModel(input);
  const mode = resolveTripo3dGenerationMode(input);

  if (model === "p2" && mode === "multiview_to_3d") {
    issues.push({
      path: ["mode"],
      message: "mode 'multiview_to_3d' is only supported when model is 'h3.5'",
    });
  }

  if (mode === "text_to_3d") {
    if (!hasNonEmptyText(input.prompt)) {
      issues.push({
        path: ["prompt"],
        message: "prompt is required when mode is 'text_to_3d'",
      });
    } else if (input.prompt.trim().length > 1024) {
      issues.push({
        path: ["prompt"],
        message: "prompt must be at most 1024 characters",
      });
    }

    if (input.negativePrompt !== undefined) {
      if (!hasNonEmptyText(input.negativePrompt)) {
        issues.push({
          path: ["negativePrompt"],
          message: "negativePrompt must be a non-empty string",
        });
      } else if (input.negativePrompt.trim().length > 255) {
        issues.push({
          path: ["negativePrompt"],
          message: "negativePrompt must be at most 255 characters",
        });
      }
    }

    rejectUnsupportedFields(
      [
        ["imageUrl", input.imageUrl],
        ["imageUrls", input.imageUrls],
        ["textureAlignment", input.textureAlignment],
        ["orientation", input.orientation],
      ],
      "only valid for image_to_3d or multiview_to_3d modes",
      issues,
    );
  } else {
    rejectUnsupportedFields(
      [
        ["prompt", input.prompt],
        ["negativePrompt", input.negativePrompt],
        ["imageSeed", input.imageSeed],
      ],
      "only supported when mode is 'text_to_3d'",
      issues,
    );

    if (mode === "image_to_3d") {
      if (input.imageUrl === undefined) {
        issues.push({
          path: ["imageUrl"],
          message: "imageUrl is required when mode is 'image_to_3d'",
        });
      }
      if (input.imageUrls !== undefined) {
        issues.push({
          path: ["imageUrls"],
          message: "imageUrls is only valid when mode is 'multiview_to_3d'",
        });
      }
    } else {
      if (input.imageUrls === undefined) {
        issues.push({
          path: ["imageUrls"],
          message: "imageUrls is required when mode is 'multiview_to_3d'",
        });
      }
      if (input.imageUrl !== undefined) {
        issues.push({
          path: ["imageUrl"],
          message: "imageUrl is only valid when mode is 'image_to_3d'",
        });
      }
    }
  }

  if (model === "h3.5") {
    rejectUnsupportedFields(
      [
        ["delight", input.delight],
        ["quad", input.quad],
        ["exportUv", input.exportUv],
        ["exportOrientation", input.exportOrientation],
        ["textureVersion", input.textureVersion],
      ],
      "only supported when model is 'p2'",
      issues,
    );

    if (
      input.textureQuality !== undefined &&
      !tripo3dH35TextureQualities.includes(input.textureQuality as (typeof tripo3dH35TextureQualities)[number])
    ) {
      issues.push({
        path: ["textureQuality"],
        message: "textureQuality 'fast' is only supported when model is 'p2'",
      });
    }

    if (input.faceLimit !== undefined) {
      const maxFaces = input.geometryQuality === "detailed" ? 5_000_000 : 2_000_000;
      if (!Number.isInteger(input.faceLimit) || input.faceLimit < 1000 || input.faceLimit > maxFaces) {
        issues.push({
          path: ["faceLimit"],
          message:
            maxFaces === 5_000_000
              ? "faceLimit must be an integer between 1000 and 5000000 for h3.5 detailed geometry"
              : "faceLimit must be an integer between 1000 and 2000000 for h3.5 standard geometry",
        });
      }
    }
  } else {
    rejectUnsupportedFields(
      [
        ["geometryQuality", input.geometryQuality],
        ["textureAlignment", input.textureAlignment],
        ["orientation", input.orientation],
        ["upscale", input.upscale],
      ],
      "only supported when model is 'h3.5'",
      issues,
    );

    if (input.faceLimit !== undefined) {
      const maxFaces = input.quad === true ? 25_000 : 50_000;
      if (!Number.isInteger(input.faceLimit) || input.faceLimit < 48 || input.faceLimit > maxFaces) {
        issues.push({
          path: ["faceLimit"],
          message:
            maxFaces === 25_000
              ? "faceLimit must be an integer between 48 and 25000 when quad is true"
              : "faceLimit must be an integer between 48 and 50000 for p2",
        });
      }
    }

    if (
      input.textureQuality === "fast" &&
      input.textureVersion !== undefined &&
      input.textureVersion !== "v3.5-20260815"
    ) {
      issues.push({
        path: ["textureVersion"],
        message: "textureQuality 'fast' requires textureVersion 'v3.5-20260815'",
      });
    }
  }

  return issues;
}

/**
 * Validate input parameters and face limits for submit_remesh.
 */
export function collectTripo3dRemeshIssues(input: Tripo3dRemeshSubmitInput): Tripo3dIssue[] {
  const issues: Tripo3dIssue[] = [];

  if (input.meshUrl === undefined || !isHttpUrl(input.meshUrl)) {
    issues.push({
      path: ["meshUrl"],
      message: "meshUrl must be a valid http(s) URL",
    });
  }

  if (input.faceLimit !== undefined) {
    const maxFaces = input.quad === true ? 10_000 : 20_000;
    if (!Number.isInteger(input.faceLimit) || input.faceLimit < 500 || input.faceLimit > maxFaces) {
      issues.push({
        path: ["faceLimit"],
        message:
          maxFaces === 10_000
            ? "faceLimit must be an integer between 500 and 10000 when quad is true"
            : "faceLimit must be an integer between 500 and 20000",
      });
    }
  }

  if (input.partNames !== undefined) {
    if (input.partNames.length === 0) {
      issues.push({
        path: ["partNames"],
        message: "partNames must contain at least 1 item",
      });
    } else {
      for (let index = 0; index < input.partNames.length; index += 1) {
        if (!hasNonEmptyText(input.partNames[index])) {
          issues.push({
            path: ["partNames", index],
            message: `partNames[${index}] must be a non-empty string`,
          });
        }
      }
    }
  }

  return issues;
}

/**
 * Validate input parameters for submit_mesh_segmentation.
 */
export function collectTripo3dSegmentIssues(input: Tripo3dSegmentSubmitInput): Tripo3dIssue[] {
  const issues: Tripo3dIssue[] = [];

  if (input.meshUrl === undefined || !isHttpUrl(input.meshUrl)) {
    issues.push({
      path: ["meshUrl"],
      message: "meshUrl must be a valid http(s) URL",
    });
  }

  return issues;
}
