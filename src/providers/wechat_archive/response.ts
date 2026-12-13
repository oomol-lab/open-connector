// These names occur in WeChat image, voice, sticker and forwarded-media payloads.
const mediaKeyName = "(?:aes[_-]?key|cdn[_-]?(?:(?:thumb[_-]?aes|thumb|data)[_-]?)?key|media[_-]?key|encrypt[_-]?key)";
const mediaKeyField = new RegExp(`^${mediaKeyName}$`, "i");
const mediaKeyMention = new RegExp(`\\b${mediaKeyName}\\b`, "i");
const mediaKeyAssignment = new RegExp(`\\b${mediaKeyName}\\b[\\s"']*[:=]`, "i");

/** Copy archive data for callers without media keys; preserve exact IDs and the source objects. */
export function publicExport<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (key, field) => {
      if (mediaKeyField.test(key)) return undefined;
      if (typeof field === "bigint") return field.toString();
      // Raw and quoted XML can carry keys in attributes, elements, CDATA or escaped inner XML.
      // Withhold the opaque string rather than attempting to rewrite nested XML. Parsed content remains usable.
      if (
        typeof field === "string" &&
        mediaKeyMention.test(field) &&
        (/<|&(?:amp;)*(?:lt|#0*60|#x0*3c);/i.test(field) || mediaKeyAssignment.test(field))
      )
        return "[Media credentials omitted]";
      return field;
    }),
  );
}
