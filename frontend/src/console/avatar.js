import { request } from "./api";

export const avatarTypes = ["image/jpeg", "image/png", "image/webp"];

const maxUploadBytes = 4 * 1024; // Request-body budget for the production proxy.
const maxOssUploadBytes = 512 * 1024;

export async function prepareAvatar(file, { oss = false } = {}) {
  if (!avatarTypes.includes(file.type)) {
    throw new Error("请选择 JPG、PNG 或 WebP 图片。");
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new Error("请选择 10 MB 以内的图片。");
  }

  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error("无法读取这张图片，请重新选择。");
  });
  const canvas = document.createElement("canvas");
  const side = Math.min(bitmap.width, bitmap.height);
  const context = canvas.getContext("2d");
  const encode = (type, quality) =>
    new Promise((resolve) => canvas.toBlob(resolve, type, quality));

  function draw(maxSize, opaque = false) {
    const size = Math.min(side, maxSize);
    canvas.width = canvas.height = size;
    if (opaque) {
      context.fillStyle = "#fff";
      context.fillRect(0, 0, size, size);
    }
    context.drawImage(
      bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2,
      side, side, 0, 0, size, size,
    );
  }

  try {
    if (context) {
      draw(256);
      const png = await encode("image/png");
      if (png && png.size <= (oss ? maxOssUploadBytes : maxUploadBytes)) return png;
      if (oss) throw new Error("无法生成符合 OSS 上传大小限制的头像，请重新选择图片。");

      for (const size of [160, 128, 96, 64, 32]) {
        draw(size, true);
        for (const quality of [0.82, 0.65]) {
          const jpeg = await encode("image/jpeg", quality);
          if (jpeg?.type === "image/jpeg" && jpeg.size <= maxUploadBytes) return jpeg;
        }
      }

      draw(24);
      const fallback = await encode("image/png");
      if (fallback && fallback.size <= maxUploadBytes) return fallback;
    }
    throw new Error("无法生成符合上传大小限制的头像，请重新选择图片。");
  } finally {
    bitmap.close();
  }
}

export async function uploadAvatarToOss(image, csrf) {
  const { url, fields, uploadId } = await request("/api/user/avatar/upload", { data: {}, csrf });
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  form.append("file", image, "avatar.png");

  const response = await fetch(url, { method: "POST", body: form, credentials: "omit", redirect: "error" });
  if (!response.ok) throw new Error("头像上传到 OSS 失败，请重新选择图片。");
  return request("/api/user/avatar/complete", { data: { uploadId }, csrf });
}
