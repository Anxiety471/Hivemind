import { expect, test } from "@playwright/test";
import {
  captureScreenshot,
  completeOnboarding,
  openUserSettings,
  signup,
} from "../helpers/helpers";

test("a memory key is created once, works on the endpoint, and can be revoked", async ({
  page,
}, testInfo) => {
  const stamp = Date.now();
  await signup(page, `ai-tools-${stamp}@rakazo.test`, "password12", "AI tools");
  await completeOnboarding(page);
  const settings = await openUserSettings(page, "memory");
  const section = settings.getByTestId("ai-tools-settings");
  await expect(section.getByRole("heading", { name: "Connect an AI tool" })).toBeVisible();

  await section.getByRole("button", { name: "Create key", exact: true }).click();
  await section.getByLabel("Name").fill("Laptop");
  await section.getByRole("button", { name: "Create key", exact: true }).click();

  const secret = section.getByLabel("Your key");
  await expect(secret).toBeVisible();
  const value = await secret.inputValue();
  expect(value).toMatch(/^rkm_[A-Za-z0-9_-]{43}$/);
  await expect(section.getByText("Read only")).toBeVisible();
  const origin = new URL(page.url()).origin;
  await expect(section.getByLabel("Install", { exact: true })).toHaveValue(
    `curl -fsSL ${origin}/install-mcp.sh | sh`,
  );
  await captureScreenshot(page, testInfo, "settings-memory-ai-tools");

  // The endpoint answers the handshake only for that key, through the same origin the app uses.
  const handshake = {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "e2e", version: "1" },
    },
  };
  const headers = { accept: "application/json, text/event-stream" };
  const anonymous = await page.request.post("/api/mcp", { headers, data: handshake });
  expect(anonymous.status()).toBe(401);
  const withKey = await page.request.post("/api/mcp", {
    headers: { ...headers, authorization: `Bearer ${value}` },
    data: handshake,
  });
  expect(withKey.status()).toBe(200);
  const installer = await page.request.get("/install-mcp.sh");
  expect(installer.status()).toBe(200);
  expect(await installer.text()).toContain(`RAKAZO_ORIGIN="${origin}"`);

  await section.getByRole("button", { name: "Revoke Laptop" }).click();
  await expect(section.getByText("Laptop")).toHaveCount(0);
  const revoked = await page.request.post("/api/mcp", {
    headers: { ...headers, authorization: `Bearer ${value}` },
    data: handshake,
  });
  expect(revoked.status()).toBe(401);
});
