import { describe, expect, it } from "vitest";
import { fileFormatsFromDescription } from "./fileFormats";

describe("fileFormatsFromDescription", () => {
  it("lists formats in the order the description names them, once each", () => {
    expect(fileFormatsFromDescription("Includes OBJ and STL files, plus a second .stl for the base.")).toEqual([
      "OBJ",
      "STL",
    ]);
  });

  it("reads dotted extensions in any case and folds aliases", () => {
    expect(fileFormatsFromDescription("Files: model.3mf, part.STP and part.step")).toEqual(["3MF", "STEP"]);
  });

  it("ignores ordinary words that happen to share a format's name", () => {
    expect(fileFormatsFromDescription("Assemble it step by step; blend the seams.")).toEqual([]);
  });

  it("returns nothing for an empty description", () => {
    expect(fileFormatsFromDescription(null)).toEqual([]);
    expect(fileFormatsFromDescription("")).toEqual([]);
  });
});
