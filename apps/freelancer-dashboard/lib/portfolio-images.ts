export const COVER_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const COVER_ACCEPT = COVER_TYPES.join(",");
export const COVER_MAX_BYTES = 5 * 1024 * 1024;
export const NEW_COVERS_MAX_BYTES = 14 * 1024 * 1024;

const MB = 1024 * 1024;

export const COVER_TYPE_MESSAGE = "Use a PNG, JPEG or WebP image.";
export const COVER_SIZE_MESSAGE = `Cover images must be ${COVER_MAX_BYTES / MB} MB or smaller.`;
export const COVER_BUDGET_MESSAGE = `New cover images can add up to ${NEW_COVERS_MAX_BYTES / MB} MB per save. Save your profile, then add more projects.`;

export const isNewCover = (url: string): boolean => url.startsWith("data:");

export const dataUrlBytes = (url: string): number => {
  const comma = url.indexOf(",");
  if (comma < 0) return 0;
  const payload = url.slice(comma + 1);
  const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((payload.length * 3) / 4) - padding);
};

export const newCoverBytes = (
  portfolios: readonly { coverUrl: string }[],
): number =>
  portfolios.reduce(
    (total, item) =>
      isNewCover(item.coverUrl) ? total + dataUrlBytes(item.coverUrl) : total,
    0,
  );

export const validateCoverFile = (
  file: { type: string; size: number },
  pendingNewBytes: number,
): string | null => {
  if (!COVER_TYPES.some((type) => type === file.type)) {
    return COVER_TYPE_MESSAGE;
  }
  if (file.size > COVER_MAX_BYTES) return COVER_SIZE_MESSAGE;
  if (pendingNewBytes + file.size > NEW_COVERS_MAX_BYTES) {
    return COVER_BUDGET_MESSAGE;
  }
  return null;
};
