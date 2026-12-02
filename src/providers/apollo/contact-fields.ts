import type { JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
export const contactFields: Record<string, JsonSchema> = {
  firstName: s.string("Contact first name."),
  lastName: s.string("Contact last name."),
  organizationName: s.string("Employer name."),
  title: s.string("Current job title."),
  accountId: s.string("Existing Apollo account ID."),
  email: s.string("Contact email address."),
  websiteUrl: s.string("Corporate website URL."),
  labelNames: s.array("List names to assign to the contact.", s.nonEmptyString("An Apollo identifier or label.")),
  contactStageId: s.string("Contact stage ID."),
  presentRawAddress: s.string("Contact location."),
  directPhone: s.string("Primary phone number."),
  corporatePhone: s.string("Office phone number."),
  mobilePhone: s.string("Mobile phone number."),
  homePhone: s.string("Home phone number."),
  otherPhone: s.string("Alternative phone number."),
  typedCustomFields: s.looseObject("Custom field IDs mapped to their values for this workspace."),
  runDedupe: s.boolean(
    "Whether to match and update an existing contact. Defaults to false. Supplied fields overwrite matching records; omitted fields remain unchanged. An empty email can clear the existing email.",
  ),
};
