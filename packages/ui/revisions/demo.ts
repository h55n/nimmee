import { compareArtifactText, revisionPresentation, validateArtifactRevisions } from "./presentation.ts";

// Synthetic deterministic fixture. No file import, account, renderer, or provider.
const list = validateArtifactRevisions({
  artifactId: "review-plan",
  title: "Studio review plan",
  revisions: [
    { id: "v2", ordinal: "2", createdAt: "2026-12-27T10:30:00.000Z", authorLabel: "Review assistant", summary: "Updated deadline", kind: "text" },
    { id: "v1", ordinal: "1", createdAt: "2026-12-27T10:00:00.000Z", authorLabel: "Example author", summary: "Initial draft", kind: "text" },
  ],
});
for (const item of revisionPresentation(list)) console.log(item.label + " · " + item.revision.summary);
const result = compareArtifactText(list,
  { artifactId: "review-plan", revisionId: "v1", text: "Review plan\nDeadline: Tuesday\nConfirm budget\n" },
  { artifactId: "review-plan", revisionId: "v2", text: "Review plan\nDeadline: Friday\nConfirm budget\nShare notes\n" },
);
if (result.status !== "exact") throw new Error("Synthetic comparison should be exact");
console.log(result.accessibleSummary);
for (const row of result.rows) console.log(row.kind === "omitted" ? row.label : row.label + " | " + row.text);
