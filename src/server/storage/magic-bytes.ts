// Magic byte signatures for allowed file types.
// Validation happens on the raw bytes, not the MIME type or file extension,
// so a renamed .exe cannot slip through.

export type AllowedFileType = "pdf" | "jpeg" | "png";

type Signature = {
  bytes: number[];
  offset?: number; // byte offset where signature appears (default 0)
};

const SIGNATURES: Record<AllowedFileType, Signature[]> = {
  // PDF: starts with "%PDF"
  pdf: [{ bytes: [0x25, 0x50, 0x44, 0x46] }],
  // JPEG: starts with FF D8 FF
  jpeg: [{ bytes: [0xff, 0xd8, 0xff] }],
  // PNG: starts with 89 50 4E 47 0D 0A 1A 0A
  png: [{ bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] }],
};

export const MAX_FILE_SIZE_BYTES = 5_242_880; // 5 MiB exactly

export function detectFileType(buffer: Uint8Array): AllowedFileType | null {
  for (const [type, sigs] of Object.entries(SIGNATURES) as [
    AllowedFileType,
    Signature[],
  ][]) {
    for (const sig of sigs) {
      const offset = sig.offset ?? 0;
      if (buffer.length < offset + sig.bytes.length) continue;

      const matches = sig.bytes.every(
        (byte, i) => buffer[offset + i] === byte
      );
      if (matches) return type;
    }
  }
  return null;
}

export function mimeTypeForFileType(type: AllowedFileType): string {
  switch (type) {
    case "pdf":
      return "application/pdf";
    case "jpeg":
      return "image/jpeg";
    case "png":
      return "image/png";
  }
}
