import { AppError } from "./app-error.js";

const startsWith = (contents: Buffer, signature: number[]) =>
  signature.every((byte, index) => contents[index] === byte);

const isOfficeDocument = (contents: Buffer, directory: "word/" | "xl/") =>
  startsWith(contents, [0x50, 0x4b, 0x03, 0x04]) &&
  contents.includes(Buffer.from("[Content_Types].xml")) &&
  contents.includes(Buffer.from(directory));

export const assertFileSignature = (contents: Buffer, mimeType: string) => {
  const valid =
    mimeType === "application/pdf"
      ? contents.subarray(0, 5).toString("ascii") === "%PDF-"
      : mimeType === "image/jpeg"
        ? startsWith(contents, [0xff, 0xd8, 0xff])
        : mimeType === "image/png"
          ? startsWith(contents, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
          : mimeType === "image/webp"
            ? contents.subarray(0, 4).toString("ascii") === "RIFF" &&
              contents.subarray(8, 12).toString("ascii") === "WEBP"
            : mimeType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              ? isOfficeDocument(contents, "xl/")
              : mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                ? isOfficeDocument(contents, "word/")
                : false;
  if (!valid)
    throw new AppError(
      422,
      "INVALID_FILE_CONTENT",
      "El contenido del archivo no coincide con el tipo declarado",
    );
};

export const safeOriginalName = (name: string) =>
  name
    .normalize("NFKC")
    .split("")
    .filter((character) => {
      const code = character.charCodeAt(0);
      return code > 31 && code !== 127;
    })
    .join("")
    .replace(/[\\/]/g, "-")
    .trim()
    .slice(0, 255) || "documento";
