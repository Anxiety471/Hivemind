import { modelSupportsRole } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { decisionModel, decisionModelCatalog } from "./decision-models.js";

describe("decision model catalog", () => {
  const catalog = decisionModelCatalog();
  const typesafe = catalog.find((entry) => entry.provider === "typesafe");

  it("lists Jev under TypeSafe as a decisions-only model with a catalog probe", () => {
    expect(typesafe).toMatchObject({
      provider: "typesafe",
      providerName: "TypeSafe",
      id: "jev-1.14.0",
      label: "Jev 1.14 (TypeSafe)",
      protocol: "decisions",
      catalogProbe: true,
    });
  });

  it("is offered to the approval role only, never to a chat role", () => {
    for (const entry of catalog) {
      expect(modelSupportsRole(entry, "approval")).toBe(true);
      expect(modelSupportsRole(entry, "main")).toBe(false);
      expect(modelSupportsRole(entry, "computer")).toBe(false);
    }
  });

  it("keeps the OpenRouter entry, whose key runs it under that provider", () => {
    expect(catalog.find((entry) => entry.provider === "openrouter")?.id).toBe("typesafe/jev-1.14");
  });

  it("resolves a model only under the provider whose decisions API runs it", () => {
    expect(decisionModel("typesafe", "jev-1.14.0")).toMatchObject({ provider: "typesafe" });
    expect(decisionModel("openrouter", "jev-1.14.0")).toBeUndefined();
    expect(decisionModel("typesafe", "typesafe/jev-1.14")).toBeUndefined();
  });
});
