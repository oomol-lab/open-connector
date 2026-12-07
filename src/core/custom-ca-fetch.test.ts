import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { ProviderRequestError } from "../providers/provider-runtime.ts";
import { normalizeCertificateAuthority } from "./custom-ca-fetch.ts";

const pem = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----";

describe("normalizeCertificateAuthority", () => {
  it("returns undefined when no CA is configured", () => {
    expect(normalizeCertificateAuthority(undefined, "ca")).toBeUndefined();
    expect(normalizeCertificateAuthority("  ", "ca")).toBeUndefined();
  });

  it("keeps PEM and strips anything outside the certificate blocks", () => {
    expect(normalizeCertificateAuthority(`subject=cluster\n${pem}\ntrailing`, "ca")).toBe(`${pem}\n`);
  });

  it("decodes kubeconfig base64, including wrapped lines, to the same PEM", () => {
    const encoded = Buffer.from(pem).toString("base64");

    expect(normalizeCertificateAuthority(encoded, "ca")).toBe(`${pem}\n`);
    expect(normalizeCertificateAuthority(`${encoded.slice(0, 8)}\n${encoded.slice(8)}`, "ca")).toBe(`${pem}\n`);
  });

  it("keeps every certificate of a chain", () => {
    expect(normalizeCertificateAuthority(`${pem}\n${pem}`, "ca")).toBe(`${pem}\n${pem}\n`);
  });

  it.each([
    ["undecodable text", "not a certificate!"],
    ["base64 that is not PEM", Buffer.from("plain text").toString("base64")],
    ["a private key", "-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----"],
  ])("rejects %s", (_name, value) => {
    expect(() => normalizeCertificateAuthority(value, "ca")).toThrow(ProviderRequestError);
  });
});
