// Telegram chat migration (PLAN/02 §3.8): stores the supergroup id Telegram moved the alert chat to.
import { recordAudit } from "../audit.service";
import { setting } from "../db/schema";
import { log } from "../log.service";
import { SETTINGS, type SettingsDeps } from "../settings.service";

/** Telegram moved the chat to a supergroup: store the new id with a System audit row (PLAN/02 §3.8). */
export function onChatMigrated({ db }: Pick<SettingsDeps, "db">, newChatId: string): void {
  const key = "alerts.telegram_chat_id";
  const err = SETTINGS[key].validate(newChatId);
  if (err) throw new Error(`onChatMigrated: new chat id ${err}`);
  const now = new Date();
  // setSetting needs a user actor (FK on setting.updated_by / audit_log.actor_id); this change is the panel's own.
  db.transaction((tx) => {
    tx.insert(setting)
      .values({ key, value: newChatId, updatedAt: now, updatedBy: null })
      .onConflictDoUpdate({ target: setting.key, set: { value: newChatId, updatedAt: now, updatedBy: null } })
      .run();
    // Same bun:sqlite connection as `tx` (pattern setSettings), so the audit row commits with the setting.
    recordAudit(db, {
      actorId: null,
      actorKind: "system",
      action: "settings.update",
      target: key,
      meta: { reset: false, reason: "chat_migrated" },
    });
  });
  log.info(`[alerts] Telegram chat migrated, ${key} updated`);
}
