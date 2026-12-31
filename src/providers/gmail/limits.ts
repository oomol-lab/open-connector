// Gmail's upload ceiling applies to the complete MIME message, including encoding overhead.
export const gmailMaxMimeBytes = 35_000_000;
export const gmailMaxAttachmentBytes = 25_000_000;
// Bound per-message work independently of the byte budget.
export const gmailMaxAttachmentCount = 100;
// Google recommends at most 50 requests per multipart batch to reduce rate limiting.
export const gmailBatchSize = 50;
export const gmailBatchIdLength = 256;
// Allow time for the base64 JSON transfer, decoding and transit storage.
export const gmailTransferTimeoutMs = 120_000;
