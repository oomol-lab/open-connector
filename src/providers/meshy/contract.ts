export const meshyGenerationModes = ["text_to_3d", "image_to_3d", "multi_image_to_3d"] as const;

export type MeshyGenerationMode = (typeof meshyGenerationModes)[number];

export const meshySmartTopologyModels = ["meshy-t2.5", "meshy-t2", "meshy-t3-preview"] as const;

export const meshyAiModels = [
  "latest",
  "meshy-7.5",
  "meshy-7.1",
  "meshy-6",
  "meshy-6-lite",
  "meshy-t2.5",
  "meshy-t2",
  "meshy-t3-preview",
] as const;

export const meshyTextureModels = ["meshy-7", "meshy-n1", "meshy-6-lite"] as const;

export const meshyTextureResolutions = ["2k", "4k", "8k"] as const;

export const meshyGeometryResolutions = ["standard", "2k", "4k"] as const;

export const meshyTopologies = ["triangle", "quad"] as const;

export const meshyPoseModes = ["a-pose", "t-pose"] as const;

export const meshyTargetFormats = ["glb", "obj", "fbx", "stl", "usdz", "3mf"] as const;

export const meshyOriginPositions = ["bottom", "center"] as const;
