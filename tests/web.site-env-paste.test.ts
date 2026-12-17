import { describe, expect, test } from "bun:test";
import { parseEnvPaste, pasteApplicable } from "@/web/site/env.paste";
import { smartPaste, wantsSmartPaste, wizardPaste } from "@/web/site/env.paste-rows";
import { summarizePaste } from "@/web/site/env.paste-summary";
import { liveNotice, runPaste, undoPaste } from "@/web/site/env.paste-undo";
import { type EnvDraft, type EnvRow, emptyEnvDraft, newEnvRow, RESERVED_ENV_KEYS } from "@/web/site/env.rows";

const ctx = { existing: [], locked: RESERVED_ENV_KEYS, entry: [] };
const parse = (text: string) => parseEnvPaste(text, ctx);
const pairs = (rows: readonly EnvRow[]) => rows.map((r) => [r.key, r.value]);
const draftOf = (rows: EnvRow[]): EnvDraft => ({ ...emptyEnvDraft(), rows });
const locked = RESERVED_ENV_KEYS;

describe("paste formats", () => {
  test("JSON object: string, number, boolean taken literally; nested values are invalid", () => {
    const e = parse('{\n  "A": "it\'s \\"x\\"",\n  "N": 42,\n  "B": true,\n  "O": {"x": 1},\n  "PORT": "1"\n}');
    expect(e.map((x) => [x.key, x.value, x.action])).toEqual([
      ["A", 'it\'s "x"', "skip"], // value mixes ' and ": the .env cannot hold it
      ["N", "42", "new"],
      ["B", "true", "new"],
      ["", "", "skip"],
      ["PORT", "1", "skip"],
    ]);
    expect(e.map((x) => x.problems)).toEqual([["quote"], [], [], ["invalid"], ["locked"]]);
    expect(e[3]?.line).toBe(5);
  });

  test("JSON null, arrays and numbers that lose precision are invalid; exact numbers pass", () => {
    const e = parse('{"Z": null, "L": [1], "BIG": 12345678901234567890, "SAFE": 9007199254740991, "F": 1.5}');
    expect(e.map((x) => [x.key, x.action])).toEqual([
      ["", "skip"],
      ["", "skip"],
      ["", "skip"],
      ["SAFE", "new"],
      ["F", "new"],
    ]);
    expect(e[3]?.value).toBe("9007199254740991");
    expect(e[4]?.value).toBe("1.5");
  });

  test("JSON value with $ or # stays literal", () => {
    const [e] = parse('{"URL": "http://$HOST/x # not a comment"}');
    expect(e).toMatchObject({ value: "http://$HOST/x # not a comment", action: "new", problems: [] });
  });

  test("a lone { is an invalid line, not a crash", () => {
    expect(parse("{\nA=1")).toMatchObject([
      { line: 1, action: "skip" },
      { key: "A", action: "new" },
    ]);
  });

  test("yaml-ish KEY: value lines, with quotes and trailing comments", () => {
    const e = parse('A: one\nB: "two words" # c\nC:\nD:x=y');
    expect(e.map((x) => [x.key, x.value, x.action])).toEqual([
      ["A", "one", "new"],
      ["B", "two words", "new"],
      ["C", "", "new"],
      ["", "", "skip"], // "D:x=y" is not yaml; as KEY=VALUE its name is invalid
    ]);
  });

  test("docker -e / --env / compose list lines, also with the whole argument quoted", () => {
    const e = parse('-e A=1\n--env B=2\n--env=C=3\n- D=4\n-e E\n-e "F=b c"\n--env=\'G=b\'\n-e H="x y"');
    expect(e.map((x) => [x.key, x.value, x.action])).toEqual([
      ["A", "1", "new"],
      ["B", "2", "new"],
      ["C", "3", "new"],
      ["D", "4", "new"],
      ["", "", "skip"],
      ["F", "b c", "new"],
      ["G", "b", "new"],
      ["H", "x y", "new"],
    ]);
    expect(e[4]?.line).toBe(5);
  });

  test("= inside values, URLs with ports, unquoted trailing comments", () => {
    const e = parse("A=b=c==\nURL=http://x:1\nC=val # note\nD=a#b");
    expect(e.map((x) => [x.key, x.value])).toEqual([
      ["A", "b=c=="],
      ["URL", "http://x:1"],
      ["C", "val"],
      ["D", "a"], // the shared codec reads an unquoted # as a comment, like Bun
    ]);
  });

  test("CRLF and CR line ends, export, quotes, trailing comments, duplicates", () => {
    const e = parse("export A='x y' # note\r\nB=\"q\"\r\n\r\nA=last\rC=1");
    expect(e.map((x) => [x.line, x.key, x.value, x.action])).toEqual([
      [1, "A", "x y", "skip"],
      [2, "B", "q", "new"],
      [4, "A", "last", "new"],
      [5, "C", "1", "new"],
    ]);
    expect(e[0]?.problems).toEqual(["duplicate"]);
  });

  test("locked PORT/DATABASE_URL skipped, invalid keeps only its line number, multi-line flagged, rest applies", () => {
    const e = parse('PORT=1\nDATABASE_URL=x\nsk-secret line\nM="a\nb"\nOK=1');
    expect(e.map((x) => [x.line, x.key, x.action, x.problems[0]])).toEqual([
      [1, "PORT", "skip", "locked"],
      [2, "DATABASE_URL", "skip", "locked"],
      [3, "", "skip", "invalid"],
      [4, "M", "skip", "multiline"],
      [6, "OK", "new", undefined],
    ]);
    expect(pasteApplicable(e)).toBe(1);
  });

  test("empty and comment-only pastes yield nothing", () => {
    expect(parse("")).toEqual([]);
    expect(parse("# only\n\n")).toEqual([]);
    const d = draftOf([newEnvRow()]);
    const r = runPaste(d, "", { locked });
    expect(r.draft).toBe(d);
    expect(r.notice.text).toBe("No variables found in the pasted text.");
  });
});

describe("smart paste detection", () => {
  test("multi-line text in a Name field; a trailing newline alone is a plain paste", () => {
    expect(wantsSmartPaste("key", "A=1\nB=2")).toBe(true);
    expect(wantsSmartPaste("key", "anything\nelse")).toBe(true);
    expect(wantsSmartPaste("value", "secret\n")).toBe(false);
    expect(wantsSmartPaste("value", "plain-secret=x")).toBe(false);
    expect(wantsSmartPaste("key", "plain")).toBe(false);
  });
  test("Name field: KEY=VALUE, export, docker, yaml, JSON", () => {
    for (const t of ["A=1", "export A=1", "-e A=1", "A: 1", '{"A":"b"}']) expect(wantsSmartPaste("key", t)).toBe(true);
  });
  test("Value field: only when every line is a valid entry; PEM, text and JSON values paste normally", () => {
    expect(wantsSmartPaste("value", "A=1\n# note\nB=2\r\n")).toBe(true);
    const pem = "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\nabc=\n-----END PRIVATE KEY-----";
    expect(wantsSmartPaste("value", pem)).toBe(false);
    expect(wantsSmartPaste("value", "just some\nnotes here")).toBe(false);
    expect(wantsSmartPaste("value", '{\n  "A": "b"\n}')).toBe(false);
    expect(wantsSmartPaste("value", "A=1\nnot an entry")).toBe(false);
  });
});

describe("paste into the draft", () => {
  test("replaces the empty target row in place and drops other empty rows", () => {
    const rows = [newEnvRow("KEEP", "1"), newEnvRow(), newEnvRow("", "")];
    const r = smartPaste(draftOf(rows), "A=1\nB=2", { targetId: rows[1]?.id, locked });
    expect(pairs(r.draft.rows)).toEqual([
      ["KEEP", "1"],
      ["A", "1"],
      ["B", "2"],
    ]);
    expect([r.added, r.replaced, r.skipped]).toEqual([2, 0, []]);
  });

  test("overwrites a row that already has the key, appends when the target is not empty", () => {
    const rows = [newEnvRow("A", "old"), newEnvRow("X", "x")];
    const r = smartPaste(draftOf(rows), "A=new\nB=2", { targetId: rows[1]?.id, locked });
    expect(pairs(r.draft.rows)).toEqual([
      ["A", "new"],
      ["X", "x"],
      ["B", "2"],
    ]);
    expect([r.added, r.replaced]).toEqual([1, 1]);
    expect(r.draft.rows[0]?.id).toBe(rows[0]?.id); // same row, so focus and the eye toggle survive
  });

  test("a key already saved on the site becomes a replacement, like the dialog (and stops being unset)", () => {
    const d: EnvDraft = { replaced: {}, unset: new Set(["API_KEY"]), rows: [newEnvRow()] };
    const r = smartPaste(d, "API_KEY=n\nNEW=1", { targetId: d.rows[0]?.id, existing: ["API_KEY"], locked });
    expect(r.draft.replaced).toEqual({ API_KEY: "n" });
    expect(r.draft.unset.has("API_KEY")).toBe(false);
    expect(pairs(r.draft.rows)).toEqual([["NEW", "1"]]);
    expect([r.added, r.replaced]).toEqual([1, 1]);
    expect(d.replaced).toEqual({}); // the draft passed in is never mutated
  });

  test("locked keys are reported by name, invalid lines by number; no raw text of invalid lines", () => {
    const rows = [newEnvRow()];
    const r = smartPaste(draftOf(rows), "PORT=1\nsk-live-abc123 whatever\nNEW=1", { targetId: rows[0]?.id, locked });
    expect(r.skipped).toEqual([
      { line: 1, key: "PORT", reason: "locked" },
      { line: 2, key: "", reason: "invalid" },
    ]);
    const s = summarizePaste(r);
    expect(s).toBe("1 variable added, 2 skipped: PORT (set by the panel), line 2 (invalid)");
    expect(s).not.toContain("sk-live");
  });

  test("summary: counts, no values, long keys capped, extra skips folded", () => {
    const long = `K${"X".repeat(70)}`;
    const text = `A=secret-new\nB=2\nPORT=9\nbad\n${long}=1\nDATABASE_URL=x\nC=3`;
    const s = summarizePaste(smartPaste(draftOf([newEnvRow("A", "secret-old")]), text, { locked: [...locked, long] }));
    expect(s).toBe(
      `2 variables added, 1 replaced, 4 skipped: PORT (set by the panel), line 4 (invalid), ${long.slice(0, 40)}… (set by the panel), +1 more`,
    );
    expect(s).not.toContain("secret");
  });

  test("wizard dialog: PORT/DATABASE_URL skipped, form rows overwritten, blank rows removed", () => {
    const form = [newEnvRow("A", "old"), newEnvRow()];
    const entries = parseEnvPaste("A=new\nPORT=1\nDATABASE_URL=x\nB=2", { existing: ["A"], locked, entry: [] });
    expect(entries.map((e) => [e.key, e.action])).toEqual([
      ["A", "replace"],
      ["PORT", "skip"],
      ["DATABASE_URL", "skip"],
      ["B", "new"],
    ]);
    expect(pairs(wizardPaste(form, entries))).toEqual([
      ["A", "new"],
      ["B", "2"],
    ]);
  });
});

describe("paste notice and Undo", () => {
  const before = draftOf([newEnvRow("A", "1"), newEnvRow()]);
  const run = runPaste(before, "A=2\nB=3", { targetId: before.rows[1]?.id, locked });

  test("Undo restores the draft from before the paste", () => {
    expect(run.notice.before).toBe(before);
    expect(run.draft.rows.map((r) => r.key)).toEqual(["A", "B"]);
    const back = undoPaste(run.notice);
    expect(back?.draft).toBe(before);
    expect(pairs(before.rows)).toEqual([
      ["A", "1"],
      ["", ""],
    ]);
    expect(back && undoPaste(back.notice)).toBeNull(); // nothing left to undo
  });

  test("the notice lives only while the draft is the one the paste produced", () => {
    expect(liveNotice(run.notice, run.draft)).toBe(run.notice);
    expect(liveNotice(run.notice, { ...run.draft, rows: [...run.draft.rows] })).toBeNull(); // an edit / Discard
    expect(liveNotice(run.notice, { ...run.draft, replaced: { X: "1" } })).toBeNull(); // saved-key edit
    expect(liveNotice(run.notice, emptyEnvDraft())).toBeNull(); // Save / Discard reset
    expect(liveNotice(null, run.draft)).toBeNull();
    const back = undoPaste(run.notice);
    expect(back && liveNotice(back.notice, back.draft)?.text).toBe("Paste undone.");
  });

  test("a paste that changes nothing offers no Undo", () => {
    const d = draftOf([newEnvRow()]);
    const r = runPaste(d, "PORT=1", { locked });
    expect(r.draft).toBe(d);
    expect(r.notice.before).toBeNull();
    expect(r.notice.text).toBe("1 skipped: PORT (set by the panel)");
    expect(r.notice.after.rows).toBe(d.rows);
  });

  test("untouched parts of the draft keep their identity", () => {
    expect(run.draft.replaced).toBe(before.replaced);
    expect(run.draft.unset).toBe(before.unset);
  });
});
