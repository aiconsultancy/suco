import { Schema } from "effect";
import { Ability } from "suco";
import { BrowserFailed } from "../_browser/contract.ts";

const { Array, Boolean, Literals, Natural, optionalKey, Struct } = Schema;
const File = Schema.NonEmptyString;
const upTo = (longest: number) => File.check(Schema.isMaxLength(longest));

const Area = Schema.Record(Literals(["x", "y", "width", "height"]), Natural);
export const Comparison = Struct({
  isSame: Boolean.annotate({ description: "No person can see a difference" }),
  changes: Array(Area).annotate({
    description:
      "At most 12, from top to bottom, in pixels of the whole picture `after`. With a height of 0, something is gone there. What only moved up or down is not here",
  }),
  more: Boolean.annotate({ description: "If there are smaller ones too" }),
  share: Schema.Finite.annotate({
    description: "Of the picture, from 0 to 1. Over 0.3, there are no boxes",
  }),
});

export class MakeReviewCard extends Ability("make-review-card", {
  description:
    "What is different between two pictures of a page or an app? Finds what changed, and makes one new PNG for a pull request: a title, and `Before` and `After` of the part that changed, with a box around it. Can also show one picture alone. Use only pictures with made-up data, and look at the card before you publish it.",
  effect: "writes",
  input: {
    title: upTo(120).annotate({ description: "What is different now" }),
    text: upTo(300).annotate({ description: "One sentence about it" }),
    before: optionalKey(File).annotateKey({
      description: "A PNG, JPEG or WebP. Take both with the same width",
    }),
    after: File,
    crop: optionalKey(
      Area.check(
        Schema.makeFilter((one) => one.width * one.height > 0 || "It is empty"),
      ),
    ).annotateKey({
      description: "Compare and show only this part, and not all that changed",
    }),
    marks: optionalKey(
      Array(Struct({ text: upTo(80), area: optionalKey(Area) })).check(
        Schema.isMaxLength(4),
      ),
    ).annotateKey({
      description:
        "Numbers at the boxes, with their texts below, if a card without them does not say enough. Without an `area`, they are for the `changes`, from top to bottom, and there must be as many",
    }),
    file: File.check(Schema.isPattern(/\.png$/iu)).annotate({
      description: "The new file. It replaces nothing",
    }),
  },
  output: {
    file: Schema.NullOr(File).annotate({ description: "Null without a card" }),
    comparison: Schema.NullOr(Comparison).annotate({
      description: "Null for one picture, or if their widths are different",
    }),
  },
  errors: [BrowserFailed],
}) {}
