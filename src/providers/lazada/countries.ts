export const lazadaCountryOrigins = {
  SG: "https://api.lazada.sg",
  MY: "https://api.lazada.com.my",
  TH: "https://api.lazada.co.th",
  VN: "https://api.lazada.vn",
  ID: "https://api.lazada.co.id",
  PH: "https://api.lazada.com.ph",
} as const;
export type LazadaCountry = keyof typeof lazadaCountryOrigins;
export const lazadaSupportedCountries = ["SG", "MY", "TH", "VN", "ID", "PH"] as const;
