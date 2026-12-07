import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "assetfeed";

const fractionSchema = s.nullable(s.number("A share between 0 and 1.", { minimum: 0, maximum: 1 }));

const segmentSchema = s.requiredObject("Scores for one group of paragraphs.", {
  paragraphs: s.nullable(
    s.array("The paragraph indexes this segment covers.", s.integer("A zero-based paragraph index.")),
  ),
  words: s.nullable(s.integer("The number of words in this segment.")),
  score: fractionSchema,
  verdict: s.nullable(s.string("The classification for this segment: AI, HUMAN or UNSURE.")),
});

export const assetfeedActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "detect_ai_text",
    operationType: "read",
    description:
      "Estimate how much of an English text reads as AI-written. Returns the AI-written share, an overall verdict and per-segment scores. The overall share covers only approximately the first 3,000 words; longer text still receives segment scores. The result is a probabilistic estimate, not proof.",
    inputSchema: s.object(
      "The input payload for the AI text check.",
      {
        text: s.nonEmptyString(
          "The English text to check, one paragraph per line. Between 50 and 30,000 words; shorter or non-English text is rejected.",
        ),
      },
      { required: ["text"] },
    ),
    outputSchema: s.requiredObject("The AI text check result.", {
      aiFraction: {
        ...fractionSchema,
        description: "The AI-written share of approximately the first 3,000 words, between 0 and 1.",
      },
      unsureFraction: fractionSchema,
      verdict: s.nullable(s.string("The overall classification: AI, HUMAN or UNSURE.")),
      words: s.nullable(s.integer("The number of words in the checked text.")),
      segments: s.array("Per-segment scores, in text order.", segmentSchema),
      note: s.string("A reminder that the result is an estimate and not proof."),
    }),
  }),
];
