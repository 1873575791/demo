export async function request(path, { data, file, csrf, signal } = {}) {
  const body = file ?? JSON.stringify(data);
  const response = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    credentials: "same-origin",
    signal,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": file?.type ?? "application/json" }),
      ...(csrf ? { "X-CSRF-Token": csrf } : {}),
    },
    body,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.error || "暂时无法连接，请稍后重试");
    error.status = response.status;
    throw error;
  }
  return result;
}
