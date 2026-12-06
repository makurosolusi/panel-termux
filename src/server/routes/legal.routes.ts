import { Elysia } from "elysia";
import type { LegalInfo } from "../../shared/legal.types";
import type { Db } from "../db/client";
import { describeSetting } from "../settings.service";

/** Public GET /api/legal: the owner's opt-in contact (`legal.contact`); null when empty, never an admin email. */
export function createLegalRoutes(db: Db) {
  return new Elysia({ prefix: "/legal" }).get(
    "",
    (): LegalInfo => ({ contact: describeSetting(db, "legal.contact").value }),
  );
}
