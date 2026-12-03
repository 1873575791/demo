import { createOriginTranslator, trustedDevOrigins } from "../../config/proxyOrigin";

const urls = {
  localUrlForBrowser: "http://localhost:3000",
  lanUrlForBrowser: "http://192.168.1.5:3000",
};

test("every dev-server host counts as our own browser origin", () => {
  const origins = trustedDevOrigins(urls, "http");
  expect(origins.has("http://localhost:3000")).toBe(true);
  expect(origins.has("http://127.0.0.1:3000")).toBe(true);
  expect(origins.has("http://[::1]:3000")).toBe(true);
  expect(origins.has("http://192.168.1.5:3000")).toBe(true);
  expect(origins.has("http://localhost:3001")).toBe(false);
});

test("loopback urls expand to the other loopback hosts", () => {
  const origins = trustedDevOrigins({ localUrlForBrowser: "http://127.0.0.1:3000" }, "http");
  expect(origins.has("http://localhost:3000")).toBe(true);
  expect(origins.has("http://[::1]:3000")).toBe(true);
});

test("trusted origins translate to the API origin so writes keep passing the backend origin gate", () => {
  const translate = createOriginTranslator(trustedDevOrigins(urls, "http"), "https://zmlproxy.icu");
  expect(translate("http://127.0.0.1:3000")).toBe("https://zmlproxy.icu");
  expect(translate("http://localhost:3000")).toBe("https://zmlproxy.icu");
  expect(translate("http://192.168.1.5:3000")).toBe("https://zmlproxy.icu");
});

test("foreign or missing origins are dropped instead of forwarded", () => {
  const translate = createOriginTranslator(trustedDevOrigins(urls, "http"), "https://zmlproxy.icu");
  expect(translate("https://evil.example")).toBeNull();
  expect(translate("http://localhost:9999")).toBeNull();
  expect(translate(undefined)).toBeNull();
});

test("https dev servers keep the https scheme in trusted origins", () => {
  const origins = trustedDevOrigins({ localUrlForBrowser: "https://localhost:3000" }, "https");
  expect(origins.has("https://127.0.0.1:3000")).toBe(true);
  expect(origins.has("http://127.0.0.1:3000")).toBe(false);
});