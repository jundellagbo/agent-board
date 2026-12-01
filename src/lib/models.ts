"use client";

import { useEffect, useState } from "react";

import { models as modelApi, type ModelOption } from "./ipc";

/**
 * The models Claude's own `/model` picker offers, asked of the installed CLI
 * so the suggestions follow it as models ship. Only suggestions: the field
 * stays free text, since a CLI may accept ids no list has heard of.
 */
let claude: Promise<ModelOption[]> | null = null;

function claudeModels(): Promise<ModelOption[]> {
  claude ??= modelApi.list().then(
    (list) => {
      // An empty answer (CLI missing or slow) is asked again next time.
      if (list.length === 0) claude = null;
      return list;
    },
    () => {
      claude = null;
      return [];
    },
  );
  return claude;
}

export function useClaudeModels(): ModelOption[] {
  const [models, setModels] = useState<ModelOption[]>([]);
  useEffect(() => {
    let current = true;
    void claudeModels().then((list) => current && setModels(list));
    return () => {
      current = false;
    };
  }, []);
  return models;
}

/** Suggestions for whichever CLI a command template starts with. */
export function modelsFor(command: string, claude: ModelOption[]): ModelOption[] {
  const program = command.trim().split(/\s+/)[0]?.split("/").pop() ?? "";
  return /^claude(\.exe|\.cmd)?$/.test(program) ? claude : [];
}
