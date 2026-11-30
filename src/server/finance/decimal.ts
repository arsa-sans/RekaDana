const DECIMAL_PATTERN = /^(-)?(\d+)(?:\.(\d{1,2}))?$/;
const ZERO = BigInt(0);
const TWO = BigInt(2);
const FIFTY = BigInt(50);
const HUNDRED = BigInt(100);

export function normalizeDecimalString(
  raw: string,
  options: { allowZero: boolean; maxWholeDigits?: number }
): string | null {
  const trimmed = raw.trim();
  const match = DECIMAL_PATTERN.exec(trimmed);
  if (!match || match[1] === "-") {
    return null;
  }

  const whole = (match[2] ?? "0").replace(/^0+/, "") || "0";
  const maxDigits = options.maxWholeDigits ?? 18;
  if (whole.length > maxDigits) {
    return null;
  }

  const frac = (match[3] ?? "").padEnd(2, "0");
  if (!options.allowZero && whole === "0" && frac === "00") {
    return null;
  }

  return `${whole}.${frac}`;
}

export function parseDecimalToCents(raw: string): bigint {
  const trimmed = raw.trim();
  const match = DECIMAL_PATTERN.exec(trimmed);
  if (!match) {
    throw new Error(`Format angka desimal tidak valid: ${raw}`);
  }

  const isNegative = match[1] === "-";
  const whole = BigInt(match[2] ?? "0");
  const frac = BigInt((match[3] ?? "").padEnd(2, "0"));
  const cents = whole * HUNDRED + frac;
  return isNegative ? -cents : cents;
}

export function formatCentsToDecimal(cents: bigint): string {
  const isNegative = cents < ZERO;
  const abs = isNegative ? -cents : cents;
  const whole = abs / HUNDRED;
  const frac = (abs % HUNDRED).toString().padStart(2, "0");
  return `${isNegative ? "-" : ""}${whole.toString()}.${frac}`;
}

// Rounds scale-4 (quantity * unitCost) to scale-2 using half-up rounding.
export function multiplyScale2ToCents(qtyCents: bigint, unitCostCents: bigint): bigint {
  const product = qtyCents * unitCostCents;
  return (product + FIFTY) / HUNDRED;
}

export function divideCentsByCount(totalCents: bigint, count: number): string | null {
  if (count <= 0) {
    return null;
  }

  const divisor = BigInt(count);
  const quotient = (totalCents * TWO + divisor) / (TWO * divisor);
  return formatCentsToDecimal(quotient);
}
