import multer from 'multer';

export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 256 * 1024 * 1024, files: 2, fields: 10, fieldSize: 8192 },
  defParamCharset: 'utf8'
});
