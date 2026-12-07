import { msg } from "@/shared/i18n";
import type { DataKeyResetInput } from "@/shared/security.types";
import type { SshKeyRemoveConfirm } from "@/shared/ssh.keys.types";

/** UI strings of the security cards on Administration → System health (PLAN/04 §5.2–5.3). */
export const tSecurity = msg("security", {
  errorCodes: {
    reauth_required: "This action needs you to sign in again (your session is older than 15 minutes).",
    key_mismatch: "The data key doesn't match, so it can't be downloaded. Fix the key first.",
    key_ok: "Every secret setting can be read, so there is nothing to delete. Reload the page.",
    confirm_mismatch: "The typed word doesn't match. Type it exactly.",
    no_key:
      "No public key found. Paste a line that starts with ssh-ed25519, ssh-rsa or ecdsa-sha2-, or an https address.",
    not_a_key: "A line is not an SSH public key. Lines that start with options such as command= are not accepted here.",
    private_key: "That is a PRIVATE key. Never paste it anywhere. Use the .pub file instead.",
    not_https: "Only https:// addresses are accepted.",
    redirect_not_https: "The address sent the panel to one that is not https, so the keys were not used.",
    source_too_large: "That is too much text for a key list.",
    fetch_failed: "The keys could not be downloaded. Check the address and the phone's internet.",
    bad_fingerprint: "That key wasn't recognized. Reload the page.",
    key_not_found: "That key is not in the file anymore. Reload the page.",
    last_key:
      "This is the last key and SSH only accepts keys, so removing it would lock you out of SSH. Add another key first.",
    last_usable_key:
      "The other keys can't open a shell (limited by command=, from=, no-pty or restrict) and SSH accepts keys only, so removing this one would lock you out. Add another key first.",
    ssh_keys_symlink: "~/.ssh/authorized_keys is a link to another file, so the panel won't change it. Use a terminal.",
    ssh_keys_too_large: "~/.ssh/authorized_keys is too large for the panel. Use a terminal.",
  },
  dataKey: {
    title: "Data key",
    help: "The data key (data/secret) locks the secret settings and sessions. Without this file, the secret settings in the panel's backups can't be read. Keep a copy off the phone.",
    state: "Status",
    ok: "Matches",
    mismatch: "Doesn't match",
    mismatchBody:
      "The settings below were saved with a different data key, usually because the key file was lost or replaced. Secret settings can't be saved until this is fixed.",
    noTelegram: "Telegram notifications aren't sent until the key is fixed, because their token is locked too.",
    createdThisBoot: "The data key file was newly created when the panel last started.",
    restoreFile: "Best option: put the old data key file back, then restart the panel.",
    restoreSteps: [
      "SVDIR=$PREFIX/var/service sv down panel",
      "cp <old-file> ~/panel/data/secret && chmod 600 ~/panel/data/secret",
      "SVDIR=$PREFIX/var/service sv up panel",
    ],
    restoreStepsLabel: "Manual steps (for technical users)",
    orReset: "If the old file is gone, delete the old secret settings and fill them in again in Settings.",
    exportButton: "Download the data key",
    exportTitle: "Download the data key?",
    exportBody:
      "This file unlocks every secret setting of the panel. Once downloaded, move it from Downloads into a password manager, then delete it from Downloads. Don't keep it on this phone or in the backup bucket.",
    exported: "Data key downloaded.",
    exportedAt: "Last downloaded",
    never: "Never",
    resetButton: "Delete old secret settings",
    resetTitle: "Delete the secret settings that can't be read?",
    resetBody: (labels: string[]) =>
      `${labels.join(", ")} will be deleted and you'll have to fill them in again in Settings. This can't be undone. If you still have the old data key file, put that file back instead.`,
    resetDone: "Old secret settings deleted. Fill them in again in Settings.",
    resetWord: "delete" satisfies DataKeyResetInput["confirm"],
  },
  reauth: {
    body: "This action needs you to sign in again (your session is older than 15 minutes).",
    button: "Sign in again",
    freshNote:
      "Signing in again stops a stolen cookie from being used on another device; it doesn't protect against a taken-over Google account. Turn on 2-Step Verification for your Google account.",
  },
  access: {
    title: "Cloudflare Access",
    notHttps: "Not applicable (the panel address isn't https)",
    seen: "Detected",
    notSeen: "Not detected yet. Private paths may be open without Access. Follow step 4 in the README.",
  },
  sessions: {
    revokeUser: "Sign out of all devices",
    revokeUserTitle: (name: string) => `Sign ${name} out of all devices?`,
    revokeUserBody: "They'll have to sign in again. Their role doesn't change.",
    title: "Sessions",
    summary: (s: number, u: number) =>
      `${s} active ${s === 1 ? "session" : "sessions"} from ${u} ${u === 1 ? "user" : "users"}. A session ends at most 30 days after sign-in.`,
    revokeAll: "Sign out every user",
    revokeAllTitle: "Sign out every user?",
    revokeAllBody:
      "Everyone, including you on other devices, will have to sign in again. The session on this device stays.",
    revokedAll: (n: number) => `${n} ${n === 1 ? "session" : "sessions"} ended.`,
  },
  sshKeys: {
    title: "SSH keys",
    description:
      "Computers with one of these keys can sign in to this phone over SSH (the file ~/.ssh/authorized_keys). Keep only your own keys here.",
    loading: "Loading SSH keys…",
    loadFailed: "The SSH keys couldn't be loaded.",
    keyOnly: "Keys only",
    keyOnlyHelp: "Password sign-in is off, so SSH works only with one of these keys.",
    passwordOn: "Password sign-in on",
    passwordOnHelp: "SSH also accepts the account password (Termux or Linux user).",
    empty: "No SSH keys yet.",
    symlink: "~/.ssh/authorized_keys is a link to another file, so the panel only shows it and won't change it.",
    tooLarge: "~/.ssh/authorized_keys is too large for the panel to show. Use a terminal.",
    noName: "(no name)",
    options: "with options",
    duplicate: (n: number) => `in the file ${n} times`,
    otherLines: (n: number) =>
      `${n} other ${n === 1 ? "line" : "lines"} in the file ${n === 1 ? "is" : "are"} not a key; the panel keeps ${n === 1 ? "it" : "them"} as ${n === 1 ? "it is" : "they are"}.`,
    maintainer: "This key was shipped by server-termux 0.2.2 and earlier. Remove it only if it is not yours.",
    markMine: "This is my key",
    markedMine: "Marked as yours.",
    remove: "Remove",
    removeTitle: "Remove this SSH key?",
    removeBody: (name: string, fp: string) =>
      `${name} (${fp}) will no longer be able to sign in over SSH. If this is your own key, make sure you have another way in first.`,
    removeLastBody: (name: string, fp: string) =>
      `${name} (${fp}) is the last key. After removing it, SSH accepts only the account password (Termux or Linux user).`,
    lastKeyBlocked: "This is the last key and SSH accepts keys only, so it can't be removed. Add another key first.",
    lastUsableBlocked:
      "This is the only key that can open a shell (the others are limited by command=, from=, no-pty or restrict), and SSH accepts keys only, so it can't be removed. Add another key first.",
    notUsable: "Limited key: it can't open a normal shell from anywhere, so it doesn't count as a way in.",
    removeWord: "remove" satisfies SshKeyRemoveConfirm,
    removed: "SSH key removed.",
    addLabel: "Add a key",
    addPlaceholder: "ssh-ed25519 AAAA… you@laptop\nor https://github.com/<name>.keys",
    addHelp:
      "Paste your public key (the .pub file, one key per line), or an https address that lists keys such as https://github.com/<name>.keys.",
    add: "Add key",
    adding: "Adding…",
    added: (n: number) => `${n} SSH ${n === 1 ? "key" : "keys"} added.`,
    nothingAdded: "These keys are already in the file.",
    backupNote: "Before every change the panel keeps a copy of the old file in ~/.ssh.",
  },
  adminTrust:
    "An Admin has full control of this phone. An Admin can deploy programs that run with the same access as the panel, so they can read every file, database, and the data key, and then make themselves Super Admin. The site programs you deploy have that same access too. Give the Admin role only to people you trust as much as the phone's owner.",
} as const);
