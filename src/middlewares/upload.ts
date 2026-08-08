import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import multer from "multer";
import { env } from "../config/env.js";
import { AppError } from "../utils/app-error.js";

export const uploadRoot = path.resolve(process.cwd(), env.UPLOAD_DIR);
mkdirSync(uploadRoot, { recursive: true });

const extensions = new Map([
  ["application/pdf", ".pdf"],
  ["image/jpeg", ".jpg"],
  ["image/png", ".png"],
  ["image/webp", ".webp"],
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".xlsx"],
  ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".docx"],
]);

export const upload = multer({
  storage: multer.diskStorage({
    destination: uploadRoot,
    filename: (_req, file, callback) =>
      callback(null, `${randomUUID()}${extensions.get(file.mimetype) ?? ".bin"}`),
  }),
  limits: { fileSize: env.MAX_FILE_SIZE_MB * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, callback) => {
    if (!extensions.has(file.mimetype))
      return callback(new AppError(422, "INVALID_FILE_TYPE", "Tipo de archivo no permitido"));
    callback(null, true);
  },
});
