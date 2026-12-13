/**
 * A short code for a client's invoice numbers, from its name:
 * "SiteNorm" → SN, "Acme Building Co" → ABC, "Weblaud" → WEB.
 */
export function deriveInvoiceCode(name: string): string {
  const words = name
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9\s&/._-]/g, '')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  if (words.length === 0) return 'CL';

  if (words.length > 1) {
    return words
      .slice(0, 3)
      .map((word) => word[0])
      .join('')
      .toUpperCase();
  }

  const [word] = words;
  const capitals = word.replace(/[^A-Z]/g, '');
  const isCamelCase = capitals.length > 1 && capitals.length < word.length;
  return (isCamelCase ? capitals.slice(0, 3) : word.slice(0, 3)).toUpperCase();
}
