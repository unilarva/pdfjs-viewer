import assert from "node:assert/strict";
import test from "node:test";
import { createMinimalPdf } from "../../scripts/minimal-pdf.mjs";

test("minimal PDF has valid xref offsets and a visible rectangle shared by its pages", () => {
  const text = createMinimalPdf(3).toString("ascii");
  assert.match(text, /^%PDF-1\.4/);
  assert.match(text, /\/Kids \[4 0 R 5 0 R 6 0 R\] \/Count 3/);
  const stream = text.match(/\/Length (\d+) >>\nstream\n(.*?)endstream/s);
  assert.ok(stream);
  assert.match(stream[2], /0\.1 0\.5 0\.9 rg\n30 40 140 120 re f/);
  assert.equal(Number(stream[1]), Buffer.byteLength(stream[2]));
  const xref = Number(text.match(/startxref\n(\d+)/)?.[1]);
  assert.equal(text.slice(xref, xref + 5), "xref\n");
  for (const [index, offset] of [...text.matchAll(/^(\d{10}) 00000 n $/gm)].entries()) {
    assert.equal(text.slice(Number(offset[1])).startsWith(`${index + 1} 0 obj`), true);
  }
});
