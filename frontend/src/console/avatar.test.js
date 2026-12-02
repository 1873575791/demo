import { prepareAvatar, uploadAvatarToOss } from "./avatar";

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
    const directAvatar = await prepareAvatar(file, { oss: true });
    expect(directAvatar.type).toBe("image/png");
    expect(directAvatar.size).toBe(5000);
    expect(bitmap.close).toHaveBeenCalledTimes(2);
  } finally {
    jest.restoreAllMocks();
    global.createImageBitmap = originalCreateImageBitmap;
  }
});

test("sends avatar bytes to OSS and confirms the upload with the authenticated API", async () => {
  const url = "https://fixture-avatars.oss-cn-hangzhou.aliyuncs.com/";
  const image = new Blob([new Uint8Array(5000)], { type: "image/png" });
  const profile = { avatarUrl: "/api/user/avatar?v=fixture" };
  const originalFetch = global.fetch;
  global.fetch = jest.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ url, fields: { key: "avatar-uploads/fixture.png" }, uploadId: "fixture" }) })
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: true, json: async () => profile });

  try {
    await expect(uploadAvatarToOss(image, "csrf-token")).resolves.toEqual(profile);
    expect(global.fetch).toHaveBeenNthCalledWith(1, "/api/user/avatar/upload", expect.objectContaining({ body: "{}" }));
    const [destination, upload] = global.fetch.mock.calls[1];
    expect(destination).toBe(url);
    expect(upload.credentials).toBe("omit");
    expect(upload.body.get("key")).toBe("avatar-uploads/fixture.png");
    expect(upload.body.get("file").size).toBe(image.size);
    expect(global.fetch).toHaveBeenNthCalledWith(3, "/api/user/avatar/complete", expect.objectContaining({
      body: '{"uploadId":"fixture"}', headers: expect.objectContaining({ "X-CSRF-Token": "csrf-token" }),
    }));
  } finally {
    global.fetch = originalFetch;
  }
});
