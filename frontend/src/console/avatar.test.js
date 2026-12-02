import { prepareAvatar } from "./avatar";

test("re-encodes large avatars within the production proxy's request limit", async () => {
  const bitmap = { width: 640, height: 480, close: jest.fn() };
  const originalCreateImageBitmap = global.createImageBitmap;
  global.createImageBitmap = jest.fn().mockResolvedValue(bitmap);
  jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: jest.fn(),
    fillRect: jest.fn(),
  });
  const encode = jest.spyOn(HTMLCanvasElement.prototype, "toBlob");
  encode.mockImplementation(function (callback, type) {
    const size = type === "image/jpeg" && this.width <= 128 ? 3800 : 5000;
    callback(new Blob([new Uint8Array(size)], { type }));
  });

  try {
    const file = new File(["fixture"], "avatar.png", { type: "image/png" });
    const avatar = await prepareAvatar(file);
    expect(encode.mock.calls[0][1]).toBe("image/png");
    expect(avatar.type).toBe("image/jpeg");
    expect(avatar.size).toBeLessThanOrEqual(4096);
    expect(bitmap.close).toHaveBeenCalledTimes(1);
  } finally {
    jest.restoreAllMocks();
    global.createImageBitmap = originalCreateImageBitmap;
  }
});
