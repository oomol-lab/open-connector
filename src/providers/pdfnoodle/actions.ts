import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
const templateInput = s.requiredObject("Template to retrieve.", {
  templateId: s.string("Template identifier returned by list_templates.", { minLength: 1 }),
});
const generationFields = {
  templateId: s.string("Template identifier returned by list_templates.", { minLength: 1 }),
  data: s.looseObject("Template variables, including nested objects and arrays.", {}),
  convertToImage: s.boolean("Return a PNG instead of a PDF; defaults to false."),
  metadata: s.object(
    "Embedded PDF metadata.",
    {
      title: s.string("Document title; defaults to the template name."),
      author: s.string("Document author; defaults to pdfnoodle."),
      subject: s.string("Document subject."),
      keywords: s.array("Document keywords.", s.string("A keyword.")),
      creator: s.string("Original content creation software; defaults to pdfnoodle."),
    },
    { optional: ["title", "author", "subject", "keywords", "creator"] },
  ),
  s3_bucket: s.string("ID of a configured S3 connection; requires the high plan."),
  s3_key: s.string("Destination path and filename without extension in the configured S3 connection."),
  signedUrlExpiresIn: s.number("Signed download URL lifetime in seconds; defaults to 3600."),
  externalId: s.string("Customer UUID for an embedded white-label customized template."),
  hasCover: s.boolean("Hide the header and footer on the first page; defaults to false."),
  debug: s.boolean("Include debugging properties in the response; defaults to false."),
};
const generationOptional = [
  "convertToImage",
  "metadata",
  "s3_bucket",
  "s3_key",
  "signedUrlExpiresIn",
  "externalId",
  "hasCover",
  "debug",
];
const renderOutput = s.looseObject("PDF generation result or queued request.", {
  signedUrl: s.string("Temporary download URL; empty while processing or after failure."),
  requestId: s.string("Request identifier for queued generation."),
  statusUrl: s.string("Upstream status URL; use get_pdf_status with requestId to query safely."),
  message: s.string("Upstream generation message."),
  renderStatus: s.string("Generation status: ONGOING, SUCCESS or FAILED."),
  metadata: s.looseObject("Generation timing, file size and other upstream metadata.", {}),
});
export const pdfnoodleActions: readonly ActionDefinition[] = [
  defineProviderAction("pdfnoodle", {
    name: "list_templates",
    operationType: "read",
    requiredScopes: [],
    description: "List all pdf noodle templates available to the connected company, sorted by display name.",
    inputSchema: s.requiredObject("No parameters are required.", {}),
    outputSchema: s.looseRequiredObject("Available company templates.", {
      templates: s.array(
        "Templates sorted by display name.",
        s.looseRequiredObject("A template summary.", {
          id: s.string("Template identifier used in generation requests."),
          displayName: s.string("Human-readable template name."),
        }),
      ),
    }),
  }),
  defineProviderAction("pdfnoodle", {
    name: "get_template",
    operationType: "read",
    requiredScopes: [],
    description: "Get a pdf noodle template, or its creation status while AI template creation is pending.",
    inputSchema: templateInput,
    outputSchema: s.looseObject("Template details or creation status.", {
      template: s.looseObject("Completed template including structure, components and metadata.", {}),
      status: s.string("AI creation status: ONGOING, SUCCESS or FAILED."),
      templateId: s.string("Template identifier for a creation status response."),
      templateHtml: s.string("Created HTML, or an empty string while unavailable."),
      pdfPreviewUrl: s.string("Temporary PDF preview URL on successful AI creation."),
      metadata: s.looseObject("Creation timing or error details.", {}),
    }),
  }),
  defineProviderAction("pdfnoodle", {
    name: "get_template_variables",
    operationType: "read",
    requiredScopes: [],
    description:
      "Get the nested variable example for a completed pdf noodle template before supplying generation data.",
    inputSchema: templateInput,
    outputSchema: s.requiredObject("Template variable response.", {
      variables: s.looseObject(
        "Original variable object returned by pdf noodle, preserving all template-defined keys.",
        {},
      ),
    }),
  }),
  defineProviderAction("pdfnoodle", {
    name: "generate_pdf",
    operationType: "write",
    requiredScopes: [],
    description:
      "Generate a PDF or PNG from a pdf noodle template. Returns a signed URL, or requestId after the upstream 30-second timeout; then use get_pdf_status. Custom S3 destinations may replace an existing file.",
    inputSchema: s.object("Template generation parameters.", generationFields, {
      optional: generationOptional,
    }),
    outputSchema: renderOutput,
    followUpActions: ["pdfnoodle.get_pdf_status"],
  }),
  defineProviderAction("pdfnoodle", {
    name: "submit_pdf",
    operationType: "write",
    requiredScopes: [],
    description:
      "Queue PDF or PNG generation from a pdf noodle template. A webhook is required by the official API; the result can also be queried with get_pdf_status. Custom S3 destinations may replace an existing file.",
    inputSchema: s.object(
      "Asynchronous template generation parameters.",
      {
        ...generationFields,
        webhook: s.url("Webhook URL to receive completion notifications from pdf noodle."),
      },
      { optional: generationOptional },
    ),
    outputSchema: s.looseRequiredObject("Accepted generation request.", {
      requestId: s.string("Queued generation request identifier."),
    }),
    asyncLifecycle: { startActionId: "pdfnoodle.submit_pdf", statusActionId: "pdfnoodle.get_pdf_status" },
  }),
  defineProviderAction("pdfnoodle", {
    name: "get_pdf_status",
    operationType: "read",
    requiredScopes: [],
    description:
      "Get pdf noodle generation status and the temporary download URL without resubmitting the generation request.",
    inputSchema: s.requiredObject("Queued generation to inspect.", {
      requestId: s.string("Request identifier from submit_pdf or a queued generate_pdf response.", {
        minLength: 1,
      }),
    }),
    outputSchema: renderOutput,
    asyncLifecycle: { startActionId: "pdfnoodle.submit_pdf", statusActionId: "pdfnoodle.get_pdf_status" },
  }),
];
