export type XuidFormat = 'decimal' | 'hexadecimal';

export interface XuidRepresentations {
  decimal: string;
  hexadecimal: string;
}

export type XuidConversionResult =
  | { valid: true; representations: XuidRepresentations }
  | { valid: false; error: string };

const MAX_XUID = 0xffff_ffff_ffff_ffffn;

/** Convert a numeric XUID locally; this validates only its unsigned 64-bit format. */
export function convertXuid(input: string, format: XuidFormat): XuidConversionResult {
  const normalized = input.trim();
  if (!normalized) return { valid: false, error: 'Enter a XUID value to convert.' };

  let value: bigint;
  if (format === 'decimal') {
    if (!/^\d{1,20}$/.test(normalized)) {
      return { valid: false, error: 'Decimal format expects 1 to 20 digits.' };
    }
    value = BigInt(normalized);
  } else {
    const digits = normalized.replace(/^0x/i, '');
    if (!/^[\da-fA-F]{1,16}$/.test(digits)) {
      return { valid: false, error: 'Hexadecimal format accepts up to 16 hex digits (optional 0x prefix).' };
    }
    value = BigInt(`0x${digits}`);
  }

  if (value === 0n) return { valid: false, error: 'A XUID cannot be zero.' };
  if (value > MAX_XUID) return { valid: false, error: 'Value exceeds unsigned 64-bit integer bounds.' };

  return {
    valid: true,
    representations: {
      decimal: value.toString(10),
      hexadecimal: `0x${value.toString(16).toUpperCase().padStart(16, '0')}`,
    },
  };
}
