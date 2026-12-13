import { fileURLToPath } from "node:url";
import qrcode from "qrcode-terminal";
import { getWhatsappBaileysStatus } from "./runtime.ts";

// Reuse the host data directory; never create a second login store in this repository.
process.chdir(fileURLToPath(new URL("../../../", import.meta.url)));

let lastQrCode: string | null = null;
let lastStatus = "";

if (!process.stdout.isTTY) throw new Error("Run the pairing helper in a private, interactive terminal.");
console.log("Starting local WhatsApp Baileys session.");
console.log("Scan the QR code below from WhatsApp > Settings > Linked devices.");

async function poll(): Promise<void> {
  const status = await getWhatsappBaileysStatus();
  const currentStatus = typeof status.status === "string" ? status.status : "unknown";
  if (currentStatus !== lastStatus) {
    console.log(`Baileys status: ${currentStatus}`);
    lastStatus = currentStatus;
  }

  const qrCode = typeof status.qrCode === "string" ? status.qrCode : null;
  if (qrCode && qrCode !== lastQrCode) {
    qrcode.generate(qrCode, { small: true });
    lastQrCode = qrCode;
  }

  if (status.lastError) {
    console.error(`Baileys error: ${String(status.lastError)}`);
  }

  setTimeout(() => {
    void poll();
  }, 1_000);
}

void poll();
