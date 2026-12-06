/** GET /api/legal (public): the optional `legal.contact` setting (email or URL); null = show no address. */
export type LegalInfo = { contact: string | null };
