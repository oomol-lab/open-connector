import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "mailmanapi";

const letterServices = ["first_class", "certified", "certified_err", "priority", "priority_express"] as const;
const letterServiceDescription =
  "The USPS service: first_class, certified (Certified Mail with tracking), certified_err (Certified Mail with an electronic return receipt), priority (Priority Mail) or priority_express (Priority Mail Express).";
const postcardSizes = ["4x6", "6x9", "6x11"] as const;

const addressInputSchema = (description: string): JsonSchema =>
  s.requireAnyProperty(
    s.object(
      description,
      {
        name: s.nonWhitespaceString("The person's name, up to 40 characters.", { maxLength: 40 }),
        organization: s.nonWhitespaceString("The company or organization name."),
        line1: s.nonWhitespaceString("The street address or PO Box.", { maxLength: 64 }),
        line2: s.nonWhitespaceString("The apartment, suite or unit.", { maxLength: 64 }),
        city: s.nonWhitespaceString("The city name."),
        state: s.stringPattern("^[A-Z]{2}$", { description: "The two-letter USPS state code, such as GA." }),
        zip: s.stringPattern("^\\d{5}(-\\d{4})?$", { description: "The 5-digit ZIP Code or ZIP+4." }),
      },
      { required: ["line1", "city", "state", "zip"] },
    ),
    ["name", "organization"],
  );

const sendingFields = {
  idempotency_key: s.string(
    "A key of your own for this one piece, such as invoice-1042-reminder. A retry with the same key and content returns the same piece and never mails or charges twice.",
    { minLength: 16 },
  ),
  to: addressInputSchema("The US address the piece is mailed to."),
  from: addressInputSchema("The US return address of the sender."),
  reference: s.nonWhitespaceString("Your own reference, such as an invoice or claim number. It is never printed.", {
    maxLength: 40,
  }),
  send: s.boolean(
    "Set to true to print and mail the piece now, paid from the account's prepaid balance. The key's owner has to turn on sending without human approval first. Leave it out to get a free draft that a person reviews and pays for at approval_url.",
  ),
  max_total_cents: s.positiveInteger(
    "Only with send. The most to pay for this piece, in US cents. A piece that costs more stays a draft.",
  ),
  hold_on_warning: s.boolean(
    "Only with send. Keep the piece as a draft when the address could not be confirmed or a blank such as [Your Name] is still in the text.",
  ),
};
const optionalSendingFields = ["reference", "send", "max_total_cents", "hold_on_warning"];

const pieceIdInputSchema = s.requiredObject("The input for selecting one mailpiece.", {
  id: s.nonWhitespaceString("The mailpiece ID, which starts with mp_."),
});

const mailpieceSchema = s.looseObject(
  "A MailmanAPI mailpiece.",
  {
    id: s.string("The mailpiece ID, which starts with mp_."),
    mode: s.stringEnum(["test", "live"], { description: "Whether a test or a live key made the piece." }),
    state: s.string(
      "Where the piece is: draft, paid, screening, review, submitted, printed, mailed, in_transit, delivered, receipt_ready, canceled, failed, returned or refunded.",
    ),
    product: s.stringEnum(["letter", "postcard"], { description: "The kind of mail." }),
    service: s.stringEnum(letterServices, { description: "The USPS service." }),
    pages: s.nullableInteger("The number of letter pages."),
    total_cents: s.integer("The full price in US cents, with printing and postage."),
    approval_url: s.nullableString("The page where a person reviews a draft and pays for it."),
    mail_url: s.string("The private page with the piece's status and history."),
    preview_url: s.string("The PDF that is printed."),
    tracking_number: s.nullableString("The USPS tracking number, for services that have one."),
    receipt_url: s.nullableString("The signed return receipt as a PDF, for certified_err after delivery."),
    cancel_until: s.nullableString("The time until which an approved piece can still be canceled."),
    next_step: s.string("What to do next with this piece."),
    created_at: s.dateTime("When the piece was made."),
    updated_at: s.dateTime("When the piece last changed."),
  },
  { required: ["id", "state", "total_cents", "mail_url", "next_step"] },
);

export const mailmanapiActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "create_letter",
    operationType: "write",
    description:
      "Print and mail a physical letter in the US by USPS First-Class, Certified Mail, Priority Mail or Priority Mail Express. Without send it makes a free draft with a page where a person reviews it and pays.",
    inputSchema: s.requireExactlyOneProperty(
      s.object(
        "The letter to create.",
        {
          ...sendingFields,
          service: s.stringEnum(letterServices, { description: letterServiceDescription }),
          text: s.nonWhitespaceString(
            "The body of the letter as plain text, from the greeting on. The date and both addresses are added. Provide exactly one of text, html or pdf_url.",
          ),
          html: s.nonWhitespaceString("The whole letter as an HTML page, printed on US Letter paper."),
          pdf_url: s.url("A public https link to the letter as a portrait US Letter PDF."),
          color: s.boolean("Print in color instead of black and white."),
        },
        { optional: [...optionalSendingFields, "text", "html", "pdf_url", "color"] },
      ),
      ["text", "html", "pdf_url"],
    ),
    outputSchema: mailpieceSchema,
  }),
  defineProviderAction(service, {
    name: "create_postcard",
    operationType: "write",
    description:
      "Print and mail a physical postcard in the US, in color on both sides. Without send it makes a free draft with a page where a person reviews it and pays.",
    inputSchema: s.object(
      "The postcard to create.",
      {
        ...sendingFields,
        size: s.stringEnum(postcardSizes, { description: "The size in inches." }),
        front_url: s.url("A public https link to the front: a PNG, a JPEG or a one-page PDF."),
        back_text: s.nonWhitespaceString("The message printed on the back."),
      },
      { optional: optionalSendingFields },
    ),
    outputSchema: mailpieceSchema,
  }),
  defineProviderAction(service, {
    name: "get_mail",
    operationType: "read",
    description:
      "Get one letter or postcard with its status, USPS tracking number and, for certified_err, the signed return receipt.",
    inputSchema: pieceIdInputSchema,
    outputSchema: mailpieceSchema,
  }),
  defineProviderAction(service, {
    name: "list_mail",
    operationType: "read",
    description: "List the letters and postcards made with this API key, newest first.",
    inputSchema: s.object(
      "Paging options for listing mail.",
      {
        limit: s.integer("The number of pieces to return.", { minimum: 1, maximum: 100 }),
        cursor: s.nonWhitespaceString("The next_cursor of the previous page."),
        updated_since: s.dateTime("Only pieces that changed at or after this time."),
      },
      { required: [] },
    ),
    outputSchema: s.object("One page of mail.", {
      mail: s.array("The letters and postcards.", mailpieceSchema),
      next_cursor: s.nullableString("The cursor of the next page, or null on the last page."),
    }),
  }),
  defineProviderAction(service, {
    name: "cancel_mail",
    operationType: "destructive",
    description:
      "Cancel a draft, or an approved piece within 30 minutes of its approval. A piece canceled in time costs nothing.",
    inputSchema: pieceIdInputSchema,
    outputSchema: mailpieceSchema,
  }),
  defineProviderAction(service, {
    name: "quote_mail",
    operationType: "read",
    description: "Get the full price of a letter or postcard, with printing and postage, before making it.",
    inputSchema: {
      ...s.object(
        "What to price. A letter needs service and pages, a postcard needs size.",
        {
          product: s.stringEnum(["letter", "postcard"], { description: "The kind of mail." }),
          service: s.stringEnum(letterServices, {
            description: `${letterServiceDescription} A postcard is always first_class.`,
          }),
          pages: s.integer("The number of letter pages. Leave it out for a postcard.", { minimum: 1, maximum: 10 }),
          color: s.boolean("Price a letter in color instead of black and white."),
          size: s.stringEnum(postcardSizes, { description: "The postcard size in inches. Leave it out for a letter." }),
        },
        { optional: ["service", "pages", "color", "size"] },
      ),
      oneOf: [
        { properties: { product: { const: "letter" } }, required: ["service", "pages"], not: { required: ["size"] } },
        {
          properties: { product: { const: "postcard" }, service: { const: "first_class" } },
          required: ["size"],
          not: { anyOf: [{ required: ["pages"] }, { required: ["color"] }] },
        },
      ],
    },
    outputSchema: s.looseObject(
      "The price.",
      {
        product: s.stringEnum(["letter", "postcard"], { description: "The kind of mail." }),
        service: s.stringEnum(letterServices, { description: "The USPS service." }),
        pages: s.nullableInteger("The number of letter pages."),
        line_items: s.array("What the price is made of.", s.looseObject("One part of the price.")),
        total_cents: s.integer("The full price in US cents."),
        currency: s.string("The currency, which is usd."),
      },
      { required: ["total_cents", "currency"] },
    ),
  }),
  defineProviderAction(service, {
    name: "verify_address",
    operationType: "read",
    description: "Check whether USPS can deliver mail to a US postal address, and get the corrected address.",
    inputSchema: s.requiredObject("The address to check.", { address: addressInputSchema("The US address to check.") }),
    outputSchema: s.looseObject(
      "The result of the check.",
      {
        status: s.stringEnum(["deliverable", "corrected", "unconfirmed", "undeliverable"], {
          description: "Whether mail can be delivered there.",
        }),
        address: s.looseObject("The address as USPS writes it."),
        message: s.string("The result in one sentence."),
      },
      { required: ["status", "message"] },
    ),
  }),
  defineProviderAction(service, {
    name: "get_balance",
    operationType: "read",
    description: "Get the prepaid balance that pays for mail sent without a person approving it.",
    inputSchema: s.object("No input is needed.", {}),
    outputSchema: s.looseObject(
      "The balance of the account.",
      {
        mode: s.stringEnum(["test", "live"], { description: "Whether the key is a test or a live key." }),
        balance_cents: s.integer("The balance in US cents."),
        currency: s.string("The currency, which is usd."),
      },
      { required: ["balance_cents", "currency"] },
    ),
  }),
];
