import { getShippingRate, type ShippingRate } from "./pricing.ts";

export type ShippoAddress = {
  name: string;
  street1: string;
  city: string;
  state: string;
  zip: string;
  country?: string;
  email?: string;
  phone?: string;
};

/** USPS/Shippo need a 10-digit US phone on address_from. */
export function normalizeUsPhone(raw: unknown): string {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length === 10) return digits;
  if (digits.length === 11 && digits.startsWith("1")) return digits.slice(1);
  if (digits.length > 10) return digits.slice(-10);
  return "";
}

export function parcelForFigureValue(value: number, rates?: ShippingRate[]) {
  const rate = getShippingRate(value, rates);
  if (rate.label.includes("Small")) {
    return {
      length: "8.6875",
      width: "5.4375",
      height: "1.75",
      weight: "1",
      distance_unit: "in",
      mass_unit: "lb",
    };
  }
  if (rate.label.includes("Medium")) {
    return {
      length: "11.25",
      width: "8.75",
      height: "6",
      weight: "2",
      distance_unit: "in",
      mass_unit: "lb",
    };
  }
  return {
    length: "12",
    width: "12",
    height: "5.5",
    weight: "3",
    distance_unit: "in",
    mass_unit: "lb",
  };
}

export function storedAddressFromRecord(addr: Record<string, unknown> | null | undefined): ShippoAddress | null {
  if (!addr) return null;
  const street = String(addr.street || addr.street1 || "").trim();
  const city = String(addr.city || "").trim();
  const state = String(addr.state || "").trim();
  const zip = String(addr.zip || addr.postal_code || "").trim();
  if (!street || !city || !state || !zip) return null;
  const email = String(addr.email || "").trim();
  const phone = normalizeUsPhone(addr.phone);
  return {
    name: String(addr.name || "Recipient").trim() || "Recipient",
    street1: street,
    city,
    state,
    zip,
    country: String(addr.country || "US").trim() || "US",
    ...(email ? { email } : {}),
    ...(phone ? { phone } : {}),
  };
}

export function pickDefaultAddress(
  addresses: Array<{
    name?: string;
    street?: string;
    city?: string;
    state?: string;
    zip?: string;
    phone?: string;
    isDefault?: boolean;
  }> | null | undefined,
): ShippoAddress | null {
  if (!addresses?.length) return null;
  const addr = addresses.find((a) => a.isDefault) ?? addresses[0];
  if (!addr?.street || !addr?.city || !addr?.state || !addr?.zip) return null;
  const phone = normalizeUsPhone(addr.phone);
  return {
    name: addr.name || "Recipient",
    street1: addr.street,
    city: addr.city,
    state: addr.state,
    zip: addr.zip,
    country: "US",
    ...(phone ? { phone } : {}),
  };
}

/** First usable phone on a user's saved shipping addresses. */
export function phoneFromAddresses(
  addresses: Array<{ phone?: string; isDefault?: boolean }> | null | undefined,
): string {
  if (!addresses?.length) return "";
  const preferred = addresses.find((a) => a.isDefault) ?? addresses[0];
  const fromPreferred = normalizeUsPhone(preferred?.phone);
  if (fromPreferred) return fromPreferred;
  for (const a of addresses) {
    const p = normalizeUsPhone(a?.phone);
    if (p) return p;
  }
  return "";
}

export async function shippoRequest<T>(
  token: string,
  path: string,
  init?: RequestInit,
): Promise<T> {
  const res = await fetch(`https://api.goshippo.com${path}`, {
    ...init,
    headers: {
      Authorization: `ShippoToken ${token}`,
      "Content-Type": "application/json",
      ...(init?.headers || {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail =
      (body as { detail?: string }).detail ||
      (body as { message?: string }).message ||
      JSON.stringify(body);
    throw new Error(`Shippo ${res.status}: ${detail}`);
  }
  return body as T;
}

export function pickUspsGroundRate(
  rates: Array<{
    object_id: string;
    provider: string;
    servicelevel?: { name?: string; token?: string };
    amount: string;
  }>,
) {
  const usps = rates.filter((r) => r.provider === "USPS");
  const ground = usps.find((r) => {
    const n = (r.servicelevel?.name || "").toLowerCase();
    const t = (r.servicelevel?.token || "").toLowerCase();
    return n.includes("ground") || t.includes("ground");
  });
  return ground ?? usps[0] ?? rates[0];
}
