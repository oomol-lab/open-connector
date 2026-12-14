import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "meituan_business";

const contentOutputSchema = s.actionOutput(
  {
    content: s.nonEmptyString(
      "The Meituan AI Hub tool result as text. Structured weather, time, or vision payloads are returned as JSON text.",
    ),
  },
  "The normalized result returned by a Meituan AI Hub business tool.",
);

const coordinateInputSchema = s.actionInput(
  {
    lat: s.nonEmptyString("The latitude used to query the weather."),
    lng: s.nonEmptyString("The longitude used to query the weather."),
  },
  ["lat", "lng"],
  "The coordinates used for a Meituan weather query.",
);

const imageInputSchema = s.actionInput(
  {
    imageUrl: s.url("The public HTTP or HTTPS URL of the image to process."),
  },
  ["imageUrl"],
  "The image used for a Meituan vision request.",
);

const promptImageInputSchema = s.actionInput(
  {
    prompt: s.nonEmptyString("The image editing instruction for Meituan Vision AI."),
    imageUrl: s.nonEmptyString(
      "One or more public image URLs separated by commas, in the order the prompt references.",
    ),
  },
  ["prompt", "imageUrl"],
  "The prompt and source images used for a Meituan Vision AI edit.",
);

function defineBusinessAction(name: string, description: string, inputSchema: JsonSchema): ActionDefinition {
  return defineProviderAction(service, {
    name,
    operationType: "read",
    description,
    inputSchema,
    outputSchema: contentOutputSchema,
  });
}

export const meituanBusinessActions: ActionDefinition[] = [
  defineBusinessAction(
    "get_short_forecast_weather",
    "Get the short-term weather forecast for a latitude and longitude from Meituan Weather.",
    coordinateInputSchema,
  ),
  defineBusinessAction(
    "get_city_forecast_weather",
    "Get the fifteen-day weather forecast for a latitude and longitude from Meituan Weather.",
    coordinateInputSchema,
  ),
  defineBusinessAction(
    "get_city_real_time_weather",
    "Get the current real-time weather for a latitude and longitude from Meituan Weather.",
    coordinateInputSchema,
  ),
  defineBusinessAction(
    "datetime_is_leap_year",
    "Check whether a year is a leap year with Meituan Time Service.",
    s.actionInput(
      {
        year: s.positiveInteger("The four-digit year to check."),
      },
      ["year"],
      "The year used for the leap-year check.",
    ),
  ),
  defineBusinessAction(
    "datetime_holiday_info",
    "Look up whether a date is a public holiday and return its holiday name with Meituan Time Service.",
    s.actionInput(
      {
        date: s.nonEmptyString("The date to check. Defaults to the current date when omitted."),
        format: s.nonEmptyString(
          "The format of date, such as yyyy-MM-dd, yyyy-MM-dd HH:mm:ss, iso, or a Unix timestamp in seconds.",
        ),
        region: s.nonEmptyString("The holiday region code, such as CN or US. Defaults to CN when omitted."),
      },
      [],
      "The date and region used for the holiday lookup.",
    ),
  ),
  defineBusinessAction(
    "datetime_current_time",
    "Get the current time in a requested time zone and format from Meituan Time Service.",
    s.actionInput(
      {
        format: s.nonEmptyString(
          "The returned date-time format, such as yyyy-MM-dd HH:mm:ss, iso, or a Unix timestamp in seconds.",
        ),
        timezone: s.nonEmptyString("The time zone, such as Asia/Shanghai, UTC, or America/New_York."),
      },
      [],
      "The format and time zone used for the current-time query.",
    ),
  ),
  defineBusinessAction(
    "ocr_image_recognition",
    "Extract requested text and visual fields from an image with Meituan Vision AI OCR.",
    s.actionInput(
      {
        imageUrl: s.url("The public HTTP or HTTPS URL of the image to recognize."),
        desireKeys: s.nonEmptyString("Comma-separated text fields to extract, such as name or registration date."),
        visualKeys: s.nonEmptyString("Comma-separated visual fields to check, such as whether a red seal is present."),
        businessId: s.nonEmptyString("The business scenario identifier. Use 0 for the default scenario."),
      },
      ["imageUrl", "desireKeys", "visualKeys", "businessId"],
      "The image and fields used for photo information recognition.",
    ),
  ),
  defineBusinessAction(
    "identity_card_ocr_recognition",
    "Recognize the fields of an identity card image with Meituan Vision AI OCR.",
    imageInputSchema,
  ),
  defineBusinessAction(
    "business_license_ocr_recognition",
    "Recognize the fields of a business license image with Meituan Vision AI OCR.",
    imageInputSchema,
  ),
  defineBusinessAction(
    "food_business_license_ocr_recognition",
    "Recognize the fields of a food business license image with Meituan Vision AI OCR.",
    imageInputSchema,
  ),
  defineBusinessAction(
    "common_infomation_ocr_recognition",
    "Extract named fields from a general image with Meituan Vision AI information extraction.",
    s.actionInput(
      {
        imageUrl: s.url("The public HTTP or HTTPS URL of the image to process."),
        vlm_keys: s.nonEmptyString("Comma-separated field names to extract from the image."),
      },
      ["imageUrl", "vlm_keys"],
      "The image and field names used for general information extraction.",
    ),
  ),
  defineBusinessAction("image_label", "Label the content of an image with Meituan Vision AI.", imageInputSchema),
  defineBusinessAction(
    "quality_score_recognition",
    "Score the visual quality of an image with Meituan Vision AI.",
    imageInputSchema,
  ),
  defineBusinessAction(
    "hair_dressing",
    "Edit the hairstyle in one or more images with Meituan Vision AI.",
    promptImageInputSchema,
  ),
  defineBusinessAction(
    "manicure",
    "Edit the nail style in one or more images with Meituan Vision AI.",
    promptImageInputSchema,
  ),
  defineBusinessAction(
    "dish_generation",
    "Generate a food image from a text prompt with Meituan Vision AI.",
    s.actionInput(
      {
        prompt: s.nonEmptyString("The dish description and style for the generated image."),
        width: s.nonEmptyString("The generated image width in pixels."),
        height: s.nonEmptyString("The generated image height in pixels."),
      },
      ["prompt", "width", "height"],
      "The prompt and dimensions used for dish image generation.",
    ),
  ),
  defineBusinessAction(
    "image_super_resolution",
    "Increase the resolution of an image with Meituan Vision AI.",
    imageInputSchema,
  ),
  defineBusinessAction("image_beautify", "Beautify an image with Meituan Vision AI.", imageInputSchema),
  defineBusinessAction(
    "intelligent_image_segmentation",
    "Segment the main subjects in an image with Meituan Vision AI.",
    imageInputSchema,
  ),
];
