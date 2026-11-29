import { describe, expect, it } from "vitest";
import {
  COVER_BUDGET_MESSAGE,
  COVER_MAX_BYTES,
  COVER_SIZE_MESSAGE,
  COVER_TYPE_MESSAGE,
  dataUrlBytes,
  isNewCover,
  NEW_COVERS_MAX_BYTES,
  newCoverBytes,
  validateCoverFile,
} from "./portfolio-images";

const dataUrlOf = (bytes: number) =>
  `data:image/png;base64,${Buffer.alloc(bytes).toString("base64")}`;

describe("portfolio cover rules", () => {
  it("tells new uploads from stored urls", () => {
    expect(isNewCover("data:image/png;base64,AAAA")).toBe(true);
    expect(isNewCover("https://ik.imagekit.io/x/cover.png")).toBe(false);
  });

  it("measures the decoded size of a data url", () => {
    expect(dataUrlBytes(dataUrlOf(0))).toBe(0);
    expect(dataUrlBytes(dataUrlOf(1))).toBe(1);
    expect(dataUrlBytes(dataUrlOf(2))).toBe(2);
    expect(dataUrlBytes(dataUrlOf(3000))).toBe(3000);
    expect(dataUrlBytes("not a data url")).toBe(0);
  });

  it("counts only new covers toward the save budget", () => {
    expect(
      newCoverBytes([
        { coverUrl: dataUrlOf(10) },
        { coverUrl: "https://ik.imagekit.io/x/cover.png" },
        { coverUrl: dataUrlOf(5) },
      ]),
    ).toBe(15);
  });

  it("accepts png, jpeg and webp up to the size limit", () => {
    for (const type of ["image/png", "image/jpeg", "image/webp"]) {
      expect(validateCoverFile({ type, size: COVER_MAX_BYTES }, 0)).toBeNull();
    }
  });

  it("rejects other types, oversized files and an exhausted budget", () => {
    expect(validateCoverFile({ type: "image/svg+xml", size: 10 }, 0)).toBe(
      COVER_TYPE_MESSAGE,
    );
    expect(validateCoverFile({ type: "image/gif", size: 10 }, 0)).toBe(
      COVER_TYPE_MESSAGE,
    );
    expect(
      validateCoverFile({ type: "image/png", size: COVER_MAX_BYTES + 1 }, 0),
    ).toBe(COVER_SIZE_MESSAGE);
    expect(
      validateCoverFile(
        { type: "image/png", size: 2 },
        NEW_COVERS_MAX_BYTES - 1,
      ),
    ).toBe(COVER_BUDGET_MESSAGE);
  });

  it("keeps the save budget under the 20 MB API body limit once encoded", () => {
    expect(Math.ceil(NEW_COVERS_MAX_BYTES / 3) * 4).toBeLessThan(
      19 * 1024 * 1024,
    );
  });
});
