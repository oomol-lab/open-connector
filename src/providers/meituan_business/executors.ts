import type {
  CredentialValidationResult,
  CredentialValidators,
  ProviderExecutors,
  ProviderProxyExecutor,
} from "../../core/types.ts";
import type {
  ProviderActionHandlers,
  ApiKeyProviderContext,
  ProviderRuntimeHandler,
  ProviderActionSources,
} from "../provider-executors.ts";

import { optionalString, requiredString } from "../../core/cast.ts";
import { assertPublicHttpUrl } from "../../core/request.ts";
import { callMeituanTool, hashMeituanToken, meituanApiOrigin } from "../meituan/runtime.ts";
import { defineApiKeyProviderExecutors, mapProviderActionSources } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { providerInputError, requiredInputNumber, requiredInputString } from "../provider-runtime.ts";

const service = "meituan_business";
const meituanVisionTimeoutMs = 120_000;

interface MeituanBusinessTool {
  path: string;
  label: string;
  buildBody: (input: Record<string, unknown>) => Record<string, unknown>;
}

type MeituanBusinessToolSources = ProviderActionSources<"meituan_business", MeituanBusinessTool>;

function toolPath(group: string, toolName: string): string {
  return `/v1/api/${group}/openapi/${toolName}`;
}

function coordinateBody(input: Record<string, unknown>): Record<string, unknown> {
  return {
    lat: requiredInputString(input.lat, "lat"),
    lng: requiredInputString(input.lng, "lng"),
  };
}

function imageBody(input: Record<string, unknown>): Record<string, unknown> {
  return {
    imageUrl: readPublicImageUrl(requiredInputString(input.imageUrl, "imageUrl"), "imageUrl"),
  };
}

function promptImageBody(input: Record<string, unknown>): Record<string, unknown> {
  return {
    prompt: requiredInputString(input.prompt, "prompt"),
    imageUrl: readPublicImageUrls(requiredInputString(input.imageUrl, "imageUrl"), "imageUrl"),
  };
}

function readPublicImageUrl(value: string, fieldName: string): string {
  return assertPublicHttpUrl(value, {
    fieldName,
    createError: (message) => providerInputError(message),
  }).toString();
}

function readPublicImageUrls(value: string, fieldName: string): string {
  return value
    .split(",")
    .map((part, index) => readPublicImageUrl(part.trim(), `${fieldName}[${index}]`))
    .join(",");
}

const weather = (toolName: string): MeituanBusinessTool => ({
  path: toolPath("weather", toolName),
  label: "Meituan Weather",
  buildBody: coordinateBody,
});

const vision = (toolName: string): MeituanBusinessTool => ({
  path: toolPath("vision", toolName),
  label: "Meituan Vision",
  buildBody: imageBody,
});

const meituanBusinessToolSources: MeituanBusinessToolSources = {
  get_short_forecast_weather: weather("get_short_forecast_weather"),
  get_city_forecast_weather: weather("get_city_forecast_weather"),
  get_city_real_time_weather: weather("get_city_real_time_weather"),
  datetime_is_leap_year: {
    path: toolPath("time", "datetime_is_leap_year"),
    label: "Meituan Time",
    buildBody(input) {
      return { year: requiredInputNumber(input.year, "year") };
    },
  },
  datetime_holiday_info: {
    path: toolPath("time", "datetime_holiday_info"),
    label: "Meituan Time",
    buildBody(input) {
      return {
        date: optionalString(input.date),
        format: optionalString(input.format),
        region: optionalString(input.region),
      };
    },
  },
  datetime_current_time: {
    path: toolPath("time", "datetime_current_time"),
    label: "Meituan Time",
    buildBody(input) {
      return {
        format: optionalString(input.format),
        timezone: optionalString(input.timezone),
      };
    },
  },
  ocr_image_recognition: {
    path: toolPath("vision", "ocr_image_recognition"),
    label: "Meituan Vision",
    buildBody(input) {
      return {
        imageUrl: readPublicImageUrl(requiredInputString(input.imageUrl, "imageUrl"), "imageUrl"),
        desireKeys: requiredInputString(input.desireKeys, "desireKeys"),
        visualKeys: requiredInputString(input.visualKeys, "visualKeys"),
        businessId: requiredInputString(input.businessId, "businessId"),
      };
    },
  },
  identity_card_ocr_recognition: vision("identity_card_ocr_recognition"),
  business_license_ocr_recognition: vision("business_license_ocr_recognition"),
  food_business_license_ocr_recognition: vision("food_business_license_ocr_recognition"),
  common_infomation_ocr_recognition: {
    path: toolPath("vision", "common_infomation_ocr_recognition"),
    label: "Meituan Vision",
    buildBody(input) {
      return {
        imageUrl: readPublicImageUrl(requiredInputString(input.imageUrl, "imageUrl"), "imageUrl"),
        vlm_keys: requiredInputString(input.vlm_keys, "vlm_keys"),
      };
    },
  },
  image_label: vision("image_label"),
  quality_score_recognition: vision("quality_score_recognition"),
  hair_dressing: {
    path: toolPath("vision", "hair_dressing"),
    label: "Meituan Vision",
    buildBody: promptImageBody,
  },
  manicure: {
    path: toolPath("vision", "manicure"),
    label: "Meituan Vision",
    buildBody: promptImageBody,
  },
  dish_generation: {
    path: toolPath("vision", "dish_generation"),
    label: "Meituan Vision",
    buildBody(input) {
      return {
        prompt: requiredInputString(input.prompt, "prompt"),
        width: requiredInputString(input.width, "width"),
        height: requiredInputString(input.height, "height"),
      };
    },
  },
  image_super_resolution: vision("image_super_resolution"),
  image_beautify: vision("image_beautify"),
  intelligent_image_segmentation: vision("intelligent_image_segmentation"),
};

const meituanBusinessActionHandlers: ProviderActionHandlers<
  "meituan_business",
  ProviderRuntimeHandler<ApiKeyProviderContext>
> = mapProviderActionSources(service, meituanBusinessToolSources, (_name, tool) => {
  return (input, context) => {
    return callMeituanTool({
      apiKey: context.apiKey,
      fetcher: context.fetcher,
      signal: context.signal,
      path: tool.path,
      label: tool.label,
      timeoutMs: tool.label === "Meituan Vision" ? meituanVisionTimeoutMs : undefined,
      body: tool.buildBody(input),
    });
  };
});

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, meituanBusinessActionHandlers, {
  skipDnsValidation: true,
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: meituanApiOrigin,
  auth: { type: "api_key_header", name: "Authorization" },
  skipDnsValidation: true,
  customizeRequest({ headers }) {
    headers.set("accept", "application/json");
  },
});

export const credentialValidators: CredentialValidators = {
  async apiKey(input): Promise<CredentialValidationResult> {
    const apiKey = requiredString(input.apiKey, "apiKey", providerInputError);
    const tokenHash = hashMeituanToken(apiKey);
    return {
      profile: {
        accountId: `meituan_business:enterprise:${tokenHash}`,
        displayName: `Meituan Business Enterprise · ${tokenHash.slice(-6)}`,
      },
    };
  },
};
