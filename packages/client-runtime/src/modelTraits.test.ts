import type { ProviderOptionDescriptor } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildTraitsTriggerDisplay,
  getDescriptorStringValue,
  visibleProviderOptionDescriptors,
} from "./modelTraits.ts";

describe("buildTraitsTriggerDisplay", () => {
  it.each([
    { currentValue: undefined, defaultValue: undefined, value: null, label: "Thinking" },
    { currentValue: undefined, defaultValue: "high", value: "high", label: "High" },
    { currentValue: "low", defaultValue: undefined, value: "low", label: "Low" },
    { currentValue: "max", defaultValue: "high", value: "max", label: "Max" },
    { id: "effort", currentValue: undefined, defaultValue: undefined, value: null, label: "" },
  ])("labels Pi thinking without inventing a selection: $label ($value)", (input) => {
    const descriptor: Extract<ProviderOptionDescriptor, { type: "select" }> = {
      id: input.id ?? "thinking",
      label: "Thinking",
      type: "select",
      options: ["low", "high", "max"].map((id) => ({
        id,
        label: id[0]!.toUpperCase() + id.slice(1),
        ...(id === input.defaultValue ? { isDefault: true } : {}),
      })),
      ...(input.currentValue ? { currentValue: input.currentValue } : {}),
    };

    expect(
      buildTraitsTriggerDisplay({
        descriptors: [descriptor],
        primarySelectDescriptorId: descriptor.id,
        ultrathinkPromptControlled: false,
      }).label,
    ).toBe(input.label);
    expect(getDescriptorStringValue(descriptor)).toBe(input.value);
  });

  it("shows persistent work duration only when reasoningEffort is persistent", () => {
    const makeDescriptors = (
      effort: string,
      duration: string,
    ): ReadonlyArray<ProviderOptionDescriptor> => [
      {
        id: "reasoningEffort",
        label: "Reasoning",
        type: "select",
        options: [
          { id: "low", label: "Low", isDefault: true },
          { id: "persistent", label: "Persistent" },
        ],
        currentValue: effort,
      },
      {
        id: "persistentDurationMinutes",
        label: "Work duration",
        type: "select",
        options: [
          { id: "default", label: "Unlimited", isDefault: true },
          { id: "30", label: "30 min" },
          { id: "60", label: "60 min" },
          { id: "90", label: "90 min" },
          { id: "120", label: "120 min" },
        ],
        currentValue: duration,
      },
    ];

    expect(
      visibleProviderOptionDescriptors(makeDescriptors("low", "60")).map((item) => item.id),
    ).toEqual(["reasoningEffort"]);
    expect(
      visibleProviderOptionDescriptors(makeDescriptors("persistent", "60")).map((item) => item.id),
    ).toEqual(["reasoningEffort", "persistentDurationMinutes"]);

    expect(
      buildTraitsTriggerDisplay({
        descriptors: makeDescriptors("low", "60"),
        primarySelectDescriptorId: "reasoningEffort",
        ultrathinkPromptControlled: false,
      }).label,
    ).toBe("Low");
    expect(
      buildTraitsTriggerDisplay({
        descriptors: makeDescriptors("persistent", "default"),
        primarySelectDescriptorId: "reasoningEffort",
        ultrathinkPromptControlled: false,
      }).label,
    ).toBe("Persistent");
    expect(
      buildTraitsTriggerDisplay({
        descriptors: makeDescriptors("persistent", "45"),
        primarySelectDescriptorId: "reasoningEffort",
        ultrathinkPromptControlled: false,
      }).label,
    ).toBe("Persistent · 45 min");
  });
});
