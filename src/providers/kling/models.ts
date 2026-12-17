export const defaultKlingModel = "kling-3.0";
export const klingModels = [
  "kling-3.0-turbo",
  "kling-3.0",
  "kling-3.0-omni",
  "kling-4.0",
  "kling-4.0-flash",
  "kling-4.5-preview",
] as const;
export type KlingModel = (typeof klingModels)[number];
export const klingDraftModels = ["kling-4.5-preview"] as const;
export type KlingDraftModel = (typeof klingDraftModels)[number];
export type KlingResolution = "480p" | "720p" | "1080p" | "4k";
export type KlingAudioMode = "off" | "native" | "original";
export type KlingPromptMode = "director" | "precision";

interface KlingDefaults {
  resolution: KlingResolution;
  aspectRatio: "16:9" | "adaptive";
  duration: number | undefined;
  audioMode: KlingAudioMode;
}

export interface KlingMultimodalLimits {
  maxDuration: number;
  maxPromptLength: number;
  resolutions: readonly KlingResolution[];
  dynamicRange: boolean;
  omni: boolean;
  middleFrame: boolean;
  lastFrame: boolean;
  requireFirstFrameForLastFrame: boolean;
  maxVoices: number;
  requireImageReferenceIDs: boolean;
  promptMode: boolean;
  draftToVideo: boolean;
}

interface KlingSettingsContract {
  multiShot: boolean;
  inheritMediaSettings: boolean;
  audio: "all" | "omni";
}

interface KlingModelDefinition {
  defaults: KlingDefaults;
  settings: KlingSettingsContract;
  multimodal: KlingMultimodalLimits | undefined;
}

const classicSettings: KlingSettingsContract = {
  multiShot: true,
  inheritMediaSettings: true,
  audio: "all",
};
const multimodalSettings: KlingSettingsContract = {
  multiShot: false,
  inheritMediaSettings: false,
  audio: "omni",
};

const standardDefaults: KlingDefaults = {
  resolution: "720p",
  aspectRatio: "16:9",
  duration: 5,
  audioMode: "off",
};
const automaticDefaults: KlingDefaults = {
  resolution: "1080p",
  aspectRatio: "adaptive",
  duration: undefined,
  audioMode: "native",
};
const fullMultimodal: KlingMultimodalLimits = {
  maxDuration: 30,
  maxPromptLength: 26_000,
  resolutions: ["720p", "1080p", "4k"],
  dynamicRange: true,
  omni: true,
  middleFrame: true,
  lastFrame: true,
  requireFirstFrameForLastFrame: false,
  maxVoices: 3,
  requireImageReferenceIDs: true,
  promptMode: false,
  draftToVideo: false,
};
const fastMultimodal: KlingMultimodalLimits = {
  maxDuration: 20,
  maxPromptLength: 26_000,
  resolutions: ["720p"],
  dynamicRange: false,
  omni: true,
  middleFrame: false,
  lastFrame: false,
  requireFirstFrameForLastFrame: false,
  maxVoices: 0,
  requireImageReferenceIDs: false,
  promptMode: false,
  draftToVideo: false,
};
const previewMultimodal: KlingMultimodalLimits = {
  maxDuration: 45,
  maxPromptLength: 52_000,
  resolutions: ["480p", "1080p"],
  dynamicRange: false,
  omni: false,
  middleFrame: false,
  lastFrame: true,
  requireFirstFrameForLastFrame: true,
  maxVoices: 0,
  requireImageReferenceIDs: false,
  promptMode: true,
  draftToVideo: true,
};

// Official model capabilities and defaults drive protocol validation and request mapping.
// https://klingai.com/document-api/api/video/4-0/video-omni
// https://klingai.com/document-api/api/video/4-0-flash/video-omni
// https://klingai.com/document-api/api/video/4-5-preview/text-to-video
export const klingModelDefinitions: Record<KlingModel, KlingModelDefinition> = {
  "kling-3.0": { defaults: standardDefaults, settings: classicSettings, multimodal: undefined },
  "kling-3.0-turbo": {
    defaults: { ...standardDefaults, audioMode: "native" },
    settings: classicSettings,
    multimodal: undefined,
  },
  "kling-3.0-omni": {
    defaults: standardDefaults,
    settings: classicSettings,
    multimodal: undefined,
  },
  "kling-4.0": {
    defaults: automaticDefaults,
    settings: multimodalSettings,
    multimodal: fullMultimodal,
  },
  "kling-4.0-flash": {
    defaults: { ...automaticDefaults, resolution: "720p" },
    settings: multimodalSettings,
    multimodal: fastMultimodal,
  },
  "kling-4.5-preview": {
    defaults: automaticDefaults,
    settings: multimodalSettings,
    multimodal: previewMultimodal,
  },
};
