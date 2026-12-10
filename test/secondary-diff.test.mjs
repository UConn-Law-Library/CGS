import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { diffSecondarySources, renderSecondaryDiffMarkdown } from "../scripts/lib/secondary-diff.mjs";
import { evaluateSecondaryRefresh } from "../scripts/lib/secondary-policy.mjs";

const policy = {
  schemaVersion: "1.0.0",
  minimumCounts: { infractions: 0, feeRules: 0, indexHeadings: 0, indexItems: 0 },
  maximumRemovalPercent: { infractions: 5, feeRules: 0, indexHeadings: 5, indexEntries: 5 },
  minimumResolutionPercent: { infractions: 0, feeRuleReferences: 0, indexReferences: 0 }
};

const reference = (citation, status = "exact") => ({ display: citation, sectionCitation: citation, resolution: { status } });

// Entry IDs hash the heading, position, and text, as canonicalize_index in secondary_sources/pipeline.py does.
function heading(label, entries) {
  return {
    id: `topic-${label}`, label, position: 0,
    items: entries.map(({ text, references = [], level = 0 }, position) => ({
      id: `index-entry-${createHash("sha256").update([label, position, text].join("\0")).digest("hex").slice(0, 16)}`,
      level, text, references, see: []
    }))
  };
}

async function diff(t, beforeHeadings, afterHeadings) {
  const root = await mkdtemp(path.join(os.tmpdir(), "cgs-secondary-diff-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const write = async (name, headings) => {
    const put = async (file, value) => {
      const target = path.join(root, name, file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, JSON.stringify(value));
    };
    await put("manifest.json", { generatedAt: "2026-12-10T00:00:00Z" });
    await put("infractions/manifest.json", { counts: { resolved: 0, feeRuleReferences: 0, feeRuleResolved: 0 }, shards: [] });
    await put("infractions/fee-rules.json", { rules: [] });
    await put("statutes-index/manifest.json", { counts: { references: 0, resolved: 0 }, shards: [{ path: "a.json" }] });
    await put("statutes-index/a.json", { headings });
    return path.join(root, name);
  };
  return diffSecondarySources({ beforeDir: await write("before", beforeHeadings), afterDir: await write("after", afterHeadings) });
}

const entries = (count) => Array.from({ length: count }, (_, index) => ({ text: `Entry ${index}`, references: [reference(`1-${index + 1}`)] }));

test("an entry split near the top of a heading renumbers the rest without counting them as removed", async (t) => {
  const rest = entries(99);
  const report = await diff(t,
    [heading("COMPACTS", [{ text: "Purpose, Art. I Withdrawal" }, ...rest])],
    [heading("COMPACTS", [{ text: "Purpose, Art. I" }, { text: "Withdrawal" }, ...rest])]);
  const { added, removed, changed, renumbered, samples } = report.changes.indexEntries;
  assert.deepEqual({ added, removed, changed, renumbered }, { added: 2, removed: 1, changed: 0, renumbered: 99 });
  assert.deepEqual(samples.removed.map(({ label }) => label), ["COMPACTS: Purpose, Art. I Withdrawal"]);
  assert.equal(evaluateSecondaryRefresh(report, policy).passed, true);
  assert.match(renderSecondaryDiffMarkdown(report), /\| Index entries \| 100 \| 101 \| 2 \| 1 \| 0 \| 0 \| 99 \|/);
});

test("entries that disappear still count as removed when the rest are renumbered", async (t) => {
  const all = entries(100);
  const report = await diff(t, [heading("COMPACTS", all)], [heading("COMPACTS", all.slice(6))]);
  assert.equal(report.changes.indexEntries.removed, 6);
  assert.equal(report.changes.indexEntries.renumbered, 94);
  assert.equal(evaluateSecondaryRefresh(report, policy).passed, false);
});

test("a lost duplicate, a lost reference, and a move to another heading all count as removed", async (t) => {
  const report = await diff(t,
    [heading("A", [{ text: "First" }, { text: "Same" }, { text: "Same" }, { text: "Cited", references: [reference("1-1")] }, { text: "Moved" }]), heading("B", [])],
    [heading("A", [{ text: "Same" }, { text: "Cited" }]), heading("B", [{ text: "Moved" }])]);
  const { added, removed, renumbered } = report.changes.indexEntries;
  assert.deepEqual({ added, removed, renumbered }, { added: 2, removed: 4, renumbered: 1 });
});

test("a renumbered entry whose statute link changed is still reported as changed", async (t) => {
  const report = await diff(t,
    [heading("A", [{ text: "Cited", references: [reference("1-1")] }])],
    [heading("A", [{ text: "New" }, { text: "Cited", references: [reference("1-1", "unresolved")] }])]);
  const { added, removed, changed, resolutionChanged, renumbered, samples } = report.changes.indexEntries;
  assert.deepEqual({ added, removed, changed, resolutionChanged, renumbered }, { added: 1, removed: 0, changed: 1, resolutionChanged: 1, renumbered: 1 });
  assert.deepEqual(samples.changed[0].fields, ["resolution"]);
});

test("reordering alone is a change to publish", async (t) => {
  const report = await diff(t, [heading("A", [{ text: "One" }, { text: "Two" }])], [heading("A", [{ text: "Two" }, { text: "One" }])]);
  const { added, removed, changed, renumbered } = report.changes.indexEntries;
  assert.deepEqual({ added, removed, changed, renumbered }, { added: 0, removed: 0, changed: 0, renumbered: 2 });
  assert.equal(evaluateSecondaryRefresh(report, policy).hasChanges, true);
});
