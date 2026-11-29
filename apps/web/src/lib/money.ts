const BRL_RE = /^(\d{1,7})(?:[.,](\d{1,2}))?$/;

// Integer math on the split parts; never parseFloat * 100.
export function parseBrlToCents(input: string): number | null {
  const m = BRL_RE.exec(input.trim());
  if (!m) return null;
  const cents = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return cents > 0 ? cents : null;
}

const brl = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});

export function formatBrl(cents: number): string {
  return brl.format(cents / 100).replace(/\u00a0/g, " ");
}
