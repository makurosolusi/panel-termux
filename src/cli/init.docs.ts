// Init step "docs": the guides for people and AI agents on the phone (~/README.md, ~/CLAUDE.md + AGENTS.md link,
// ~/sites/README.md), ported from the retired server-termux installer. Runs in every mode, like the watchdog. A guide
// is written when it is missing, or when it is an unedited copy of an older text of ours (KNOWN_OLD: the server-termux
// texts, rendered with the phone's name); anything else is the user's and is never touched. A release that changes a
// guide adds the previous text's SHA-256 to KNOWN_OLD (with no name placeholder).
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import CLAUDE_MD from "../../deploy/phone/CLAUDE.md" with { type: "text" };
import README_ID from "../../deploy/phone/README.id.md" with { type: "text" };
import README from "../../deploy/phone/README.md" with { type: "text" };
import SITES_README_ID from "../../deploy/phone/sites.README.id.md" with { type: "text" };
import SITES_README from "../../deploy/phone/sites.README.md" with { type: "text" };
import { writeAtomic } from "../server/sites/site.files";
import { tr } from "./cli.locale";
import { tilde } from "./init.plan";
import { defineStep, type InitContext, type PlanLine } from "./init.types";

/** Placeholder server-termux's install.sh replaced with the phone's name (`sed s/@NAME@/$NAME/g`). */
const NAME_PLACEHOLDER = "@NAME@";
/** server-termux names: `[a-z0-9-]` only (install.sh refused anything else). */
const NAME_RE = /[a-z0-9-]+/g;

/** SHA-256 of every shipped server-termux text (0.1.0–0.3.0), keyed by the guide that replaces it. */
const KNOWN_OLD: Record<string, readonly string[]> = {
  "README.md": [
    "8343d25df9bcf4b9f68da29660a989b06c330ba1fc05782c1e0ef1e0113af580",
    "2cede5db24664ba12d7b5012054a83c3f5d74f55a3bd113d44120bece6924b89",
  ],
  "CLAUDE.md": [
    "07cd91100570ab36ff15eede58dcb5420ced7f841d70cf898a07985863d0efc7",
    "502e204b519e84f407c615f08e9daef5116ec61dfdf003ce6aa533a396c30dad",
  ],
  "sites/README.md": [
    "aa9f08394c528d1e1e0aca2a2136af49a7c7c52f1355fb601a19be9afaddb2d5",
    "3e4386103e3067b6f2ebb40aaabe03f459d8246aefe31ba652044df16d6dc9b3",
    "a5d6d46e5a420cc6b8c54fa8ef2dd369333118f72bcdabda1dda9eb93896bfd9",
    "ea38f83d737b41647ad9d20747f2b0c5c4486e9b49c0c44f144b09b012fd2821",
  ],
};

/** The guides, by path under $HOME. */
export const PHONE_DOCS: Record<string, string> = {
  "README.md": README,
  "README.id.md": README_ID,
  "CLAUDE.md": CLAUDE_MD,
  "sites/README.md": SITES_README,
  "sites/README.id.md": SITES_README_ID,
};
/** Agents that read AGENTS.md get the same rules (a relative link next to CLAUDE.md). */
const AGENTS_LINK = "AGENTS.md";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * True when `text` is a known older guide of ours: as is, or with one word put back as the server-termux name
 * placeholder. A name that also occurs in the template's own words cannot match, so such a copy is left alone.
 */
export function isKnownOld(doc: string, text: string): boolean {
  const known = KNOWN_OLD[doc];
  if (!known) return false;
  if (known.includes(sha256(text))) return true;
  for (const name of new Set(text.match(NAME_RE)))
    if (known.includes(sha256(text.replaceAll(name, NAME_PLACEHOLDER)))) return true;
  return false;
}

/** What the step found: guides to write (missing or a known older copy) and whether AGENTS.md needs the link. */
export type DocsState = { write: string[]; link: boolean };

async function detect({ host }: InitContext): Promise<DocsState> {
  const write = Object.keys(PHONE_DOCS).filter((doc) => {
    const file = join(host.paths.home, doc);
    if (!existsSync(file)) return true;
    const text = readFileSync(file, "utf8");
    return text !== PHONE_DOCS[doc] && isKnownOld(doc, text);
  });
  let link = true;
  try {
    lstatSync(join(host.paths.home, AGENTS_LINK)); // any file or link (even a dangling one) is the user's
    link = false;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      throw new Error(`init docs: lstat ~/${AGENTS_LINK} failed: ${(e as Error).message}`, { cause: e });
  }
  return { write, link };
}

function plan(_ctx: InitContext, s: DocsState): PlanLine[] {
  if (s.write.length === 0 && !s.link) return [];
  const names = [...s.write.map((d) => `~/${d}`), ...(s.link ? [`~/${AGENTS_LINK}`] : [])].join(", ");
  return [
    {
      kind: "action",
      text: tr(
        `Writing the guides for people and AI agents on this phone (${names})`,
        `Menulis panduan untuk manusia dan AI agent di HP ini (${names})`,
      ),
    },
  ];
}

async function apply(ctx: InitContext, s: DocsState): Promise<void> {
  const { home } = ctx.host.paths;
  for (const doc of s.write) {
    const file = join(home, doc);
    mkdirSync(join(file, ".."), { recursive: true });
    writeAtomic(file, PHONE_DOCS[doc] as string, { mode: 0o644 });
    ctx.state.changed.push(file);
  }
  if (s.link) {
    symlinkSync("CLAUDE.md", join(home, AGENTS_LINK));
    ctx.state.changed.push(join(home, AGENTS_LINK));
  }
  ctx.out.check(
    "ok",
    tr(
      `Guides ready: ${tilde(ctx.host, join(home, "README.md"))}`,
      `Panduan siap: ${tilde(ctx.host, join(home, "README.md"))}`,
    ),
  );
}

/** Step "docs": on-phone guides, written once. */
export const docsStep = defineStep<DocsState>({ id: "docs", detect, plan, apply });
