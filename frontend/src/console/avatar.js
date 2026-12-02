export const avatarTypes = ["image/jpeg", "image/png", "image/webp"];

export async function prepareAvatar(file) {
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
  canvas.width = canvas.height = Math.min(side, 256);
  try {
    canvas.getContext("2d").drawImage(
      bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2,
      side, side, 0, 0, canvas.width, canvas.height,
    );
  } finally {
    bitmap.close();
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob((image) => {
      if (image) resolve(image);
      else reject(new Error("无法生成头像，请重新选择图片。"));
    }, "image/png");
  });
}
