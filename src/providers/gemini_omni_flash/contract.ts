export const geminiOmniFlashModes = [
  "text_to_video",
  "image_to_video",
  "reference_to_video",
  "edit",
  "extend",
] as const;

type GeminiOmniFlashMode = (typeof geminiOmniFlashModes)[number];

export const geminiOmniFlashAspectRatios = ["16:9", "9:16"] as const;

type GeminiOmniFlashAspectRatio = (typeof geminiOmniFlashAspectRatios)[number];

export const geminiOmniFlashResolutions = ["360p", "720p", "1080p", "4k"] as const;

type GeminiOmniFlashResolution = (typeof geminiOmniFlashResolutions)[number];

export interface GeminiOmniFlashSubmitInput {
  mode?: GeminiOmniFlashMode;
  prompt?: string;
  imageUrl?: string;
  endImageUrl?: string;
  imageUrls?: string[];
  referenceVideoUrls?: string[];
  videoUrl?: string;
  aspectRatio?: GeminiOmniFlashAspectRatio;
  resolution?: GeminiOmniFlashResolution;
  duration?: number;
}

interface GeminiOmniFlashIssue {
  path: Array<string | number>;
  message: string;
}

function hasNonEmptyText(value: string | undefined): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isHttpUrl(value: string): boolean {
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

function validateUrlField(value: string | undefined, field: string, issues: GeminiOmniFlashIssue[]): void {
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
  issues: GeminiOmniFlashIssue[],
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

export function resolveGeminiOmniFlashMode(input: GeminiOmniFlashSubmitInput): GeminiOmniFlashMode | undefined {
  if (input.mode !== undefined) {
    return input.mode;
  }

  if (input.imageUrl !== undefined || input.endImageUrl !== undefined) {
    return "image_to_video";
  }

  if (input.imageUrls !== undefined || input.referenceVideoUrls !== undefined) {
    return "reference_to_video";
  }

  if (input.videoUrl !== undefined) {
    return undefined;
  }

  return "text_to_video";
}

export function collectGeminiOmniFlashSubmitIssues(input: GeminiOmniFlashSubmitInput): GeminiOmniFlashIssue[] {
  const issues: GeminiOmniFlashIssue[] = [];

  validateUrlField(input.imageUrl, "imageUrl", issues);
  validateUrlField(input.endImageUrl, "endImageUrl", issues);
  validateUrlArrayField(input.imageUrls, "imageUrls", 1, 6, issues);
  validateUrlArrayField(input.referenceVideoUrls, "referenceVideoUrls", 1, 3, issues);
  validateUrlField(input.videoUrl, "videoUrl", issues);

  const mode = resolveGeminiOmniFlashMode(input);
  if (mode === undefined) {
    issues.push({
      path: ["mode"],
      message: "mode must be 'edit' or 'extend' when videoUrl is provided",
    });
    return issues;
  }

  if (!hasNonEmptyText(input.prompt)) {
    issues.push({
      path: ["prompt"],
      message: `prompt is required when mode is '${mode}'`,
    });
  } else if (input.prompt.trim().length > 20_000) {
    issues.push({
      path: ["prompt"],
      message: "prompt must be at most 20000 characters",
    });
  }

  if (mode !== "image_to_video") {
    if (input.imageUrl !== undefined) {
      issues.push({
        path: ["imageUrl"],
        message: "imageUrl is only valid when mode is 'image_to_video'",
      });
    }
    if (input.endImageUrl !== undefined) {
      issues.push({
        path: ["endImageUrl"],
        message: "endImageUrl is only valid when mode is 'image_to_video'",
      });
    }
  } else if (input.imageUrl === undefined) {
    issues.push({
      path: ["imageUrl"],
      message: "imageUrl is required when mode is 'image_to_video'",
    });
  }

  if (mode !== "reference_to_video") {
    if (input.imageUrls !== undefined) {
      issues.push({
        path: ["imageUrls"],
        message: "imageUrls is only valid when mode is 'reference_to_video'",
      });
    }
    if (input.referenceVideoUrls !== undefined) {
      issues.push({
        path: ["referenceVideoUrls"],
        message: "referenceVideoUrls is only valid when mode is 'reference_to_video'",
      });
    }
  } else if (input.imageUrls === undefined && input.referenceVideoUrls === undefined) {
    issues.push({
      path: ["imageUrls"],
      message: "imageUrls or referenceVideoUrls is required when mode is 'reference_to_video'",
    });
  }

  const videoInputModes = mode === "edit" || mode === "extend";
  if (!videoInputModes) {
    if (input.videoUrl !== undefined) {
      issues.push({
        path: ["videoUrl"],
        message: `videoUrl is not supported when mode is '${mode}'`,
      });
    }
  } else {
    if (input.videoUrl === undefined) {
      issues.push({
        path: ["videoUrl"],
        message: `videoUrl is required when mode is '${mode}'`,
      });
    }
    if (input.aspectRatio !== undefined) {
      issues.push({
        path: ["aspectRatio"],
        message: `aspectRatio is not supported when mode is '${mode}'`,
      });
    }
  }

  if (mode === "edit") {
    if (input.duration !== undefined) {
      issues.push({
        path: ["duration"],
        message: `duration is not supported when mode is '${mode}'`,
      });
    }
  } else if (input.duration !== undefined) {
    const maxDuration = mode === "extend" || (mode === "image_to_video" && input.endImageUrl !== undefined) ? 10 : 15;
    if (!Number.isInteger(input.duration) || input.duration < 3 || input.duration > maxDuration) {
      issues.push({
        path: ["duration"],
        message:
          maxDuration === 10
            ? mode === "extend"
              ? "duration must be an integer between 3 and 10 when mode is 'extend'"
              : "duration must be an integer between 3 and 10 when endImageUrl is provided"
            : "duration must be an integer between 3 and 15",
      });
    }
  }

  if ((input.duration ?? 10) > 10 && (input.referenceVideoUrls?.length ?? 0) > 1) {
    issues.push({
      path: ["referenceVideoUrls"],
      message: "Videos longer than 10 seconds support at most one reference video",
    });
  }

  return issues;
}
