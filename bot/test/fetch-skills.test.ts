import assert from "node:assert/strict";
import { test } from "node:test";
import { scrubMarkdown } from "../../scripts/fetch-skills.mjs";

test("vendoring keeps code-sample indentation and nested list structure while tidying prose spacing", () => {
  const source = [
    "```python",
    "def a_star(frontier):",
    "    while frontier:",
    "        _, _, current = heapq.heappop(frontier)      # comment alignment",
    "```",
    "",
    "- **Pathfinding** — pop, then relax.",
    "  - Nested  point   one",
    "    - Deeper  point",
    "",
    "Prose with  double  spaces.",
  ].join("\n");
  assert.equal(scrubMarkdown(source, "game-ai"), [
    "```python",
    "def a_star(frontier):",
    "    while frontier:",
    "        _, _, current = heapq.heappop(frontier)      # comment alignment",
    "```",
    "",
    "- **Pathfinding** — pop, then relax.",
    "  - Nested point one",
    "    - Deeper point",
    "",
    "Prose with double spaces.",
  ].join("\n"));
});
