import assert from "node:assert/strict";
import { sortSelectItems } from "../../app/utils/select-items";
export function verifySelectItems() {
  const options = [
    { name: "Zebra", id: "z" },
    { name: "àlfa", id: "a" },
    { name: "Beta", id: "b", disabled: true },
  ];
  assert.deepEqual(
    sortSelectItems(options, "it", "name").map((item) => item.id),
    ["a", "b", "z"],
  );
  assert.deepEqual(
    options.map((item) => item.id),
    ["z", "a", "b"],
  );
  assert.equal(sortSelectItems(options, "en", "name")[1], options[2]);
  assert.deepEqual(sortSelectItems([100, 20, 10, 50], "it"), [10, 20, 50, 100]);
  assert.deepEqual(sortSelectItems(["Z", "Ä", "A"], "sv"), ["A", "Z", "Ä"]);
  assert.deepEqual(
    sortSelectItems(
      [
        ["Z", "A"],
        ["D", "B"],
      ],
      "it",
    ),
    [
      ["A", "Z"],
      ["B", "D"],
    ],
  );
  const grouped = [
    { type: "label", label: "First" },
    { label: "Z" },
    { label: "A" },
    { type: "separator" },
    { label: "Y" },
    { label: "B" },
  ];
  assert.deepEqual(
    sortSelectItems(grouped, "it").map((item) => item.label),
    ["First", "A", "Z", undefined, "B", "Y"],
  );
}
