import type { EIP1193Provider } from "viem";

export function walletErrorMessage(error: unknown): string {
  let code: number | undefined;
  try {
    const value = (error as { code?: unknown } | null)?.code;
    if (typeof value === "number" || (typeof value === "string" && /^-?\d{1,6}$/.test(value))) {
      code = Number(value);
    }
  } catch {
    // Provider data can include property getters.
  }

  switch (code) {
    case 4001:
      return "Wallet request rejected.";
    case 4100:
      return "Wallet authorization is not available.";
    case 4200:
      return "This wallet does not support the requested method.";
    case 4900:
      return "The wallet provider disconnected.";
    case 4901:
      return "The wallet chain disconnected.";
  }
  return "The wallet request could not be completed.";
}

export function isInjectedProvider(value: unknown): value is EIP1193Provider {
  if (typeof value !== "object" || value === null) return false;
  try {
    const provider = value as Partial<EIP1193Provider>;
    return typeof provider.request === "function" && typeof provider.on === "function" &&
      typeof provider.removeListener === "function";
  } catch {
    return false;
  }
}

export function validateWalletAnnouncement(value: unknown) {
  try {
    const detail = value as { provider?: unknown; info?: { uuid?: unknown; name?: unknown; icon?: unknown } } | null;
    if (!isInjectedProvider(detail?.provider)) return null;
    const info = detail.info;
    if (typeof info?.uuid !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(info.uuid)) return null;
    if (typeof info.name !== "string" || info.name.length > 80) return null;
    const name = info.name.replace(/[\p{Cc}\p{Cf}]/gu, "").trim();
    if (!name) return null;
    const icon = validateWalletIcon(info.icon);
    return {
      provider: detail.provider,
      info: { uuid: info.uuid.toLowerCase(), name, icon: icon?.format === "svg" ? undefined : icon?.src },
    };
  } catch {
    return null;
  }
}

export function deduplicateProviderDetails<
  T extends { info: { uuid?: string; rdns?: string; name?: string } },
>(details: readonly T[]): T[] {
  const seen = new Set<string>();
  return details.filter((detail) => {
    const key =
      detail.info.uuid ??
      detail.info.rdns ??
      detail.info.name?.toLowerCase() ??
      "unknown";
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function formatRawBalance(raw: bigint, decimals: number): string {
  if (raw < 0n) throw new Error("Negative balances are invalid.");
  const divisor = 10n ** BigInt(decimals);
  const whole = raw / divisor;
  const fraction = (raw % divisor).toString().padStart(decimals, "0");
  if (decimals === 0) return whole.toString();
  return `${whole}.${fraction.replace(/0+$/, "") || "0"}`;
}

export type WalletIconFormat =
  | "png"
  | "jpeg"
  | "gif"
  | "webp"
  | "avif"
  | "svg";

export function validateWalletIcon(
  value: unknown,
  maximumPayloadBytes = 64 * 1024,
): { src: string; format: WalletIconFormat } | null {
  if (typeof value !== "string") return null;
  const icon = value.trim();
  if (!icon || icon.length > maximumPayloadBytes * 2) return null;
  if (!/^data:image\/(?:png|jpeg|jpg|gif|webp|avif|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/i.test(icon)) {
    return null;
  }

  const comma = icon.indexOf(",");
  const header = icon.slice(0, comma).toLowerCase();
  const payload = icon.slice(comma + 1);
  if (payload.length === 0 || payload.length % 4 === 1) return null;

  let decoded: string;
  try {
    decoded = globalThis.atob(payload);
  } catch {
    return null;
  }
  if (decoded.length === 0 || decoded.length > maximumPayloadBytes) return null;

  const bytes = Uint8Array.from(decoded, (character) => character.charCodeAt(0));
  let format: WalletIconFormat | null = null;
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    format = "png";
  } else if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    format = "jpeg";
  } else if (
    bytes.length >= 6 &&
    String.fromCharCode(...bytes.slice(0, 6)) === "GIF87a"
  ) {
    format = "gif";
  } else if (
    bytes.length >= 6 &&
    String.fromCharCode(...bytes.slice(0, 6)) === "GIF89a"
  ) {
    format = "gif";
  } else if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.slice(8, 12)) === "WEBP"
  ) {
    format = "webp";
  } else if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.slice(4, 8)) === "ftyp"
  ) {
    format = "avif";
  } else if (header.includes("svg+xml")) {
    const svg = decoded.replace(/^\uFEFF/, "").trim();
    if (
      /^<svg[\s>]/i.test(svg) &&
      !/<script|<foreignObject|on\w+\s*=|(?:href|src)\s*=\s*[\"'](?:https?:|\/\/)/i.test(svg)
    ) {
      format = "svg";
    }
  }

  if (!format) return null;
  if (
    (format === "png" && !header.includes("image/png")) ||
    (format === "jpeg" && !header.includes("image/jpeg") && !header.includes("image/jpg")) ||
    (format === "gif" && !header.includes("image/gif")) ||
    (format === "webp" && !header.includes("image/webp")) ||
    (format === "avif" && !header.includes("image/avif")) ||
    (format === "svg" && !header.includes("image/svg+xml"))
  ) {
    return null;
  }
  return { src: icon, format };
}
