import { useCallback, useState, type SetStateAction } from "react";
import {
  defaultAnalystRuntimeCommand,
  type VoiceAnalystDraftSettings,
} from "../codexVoice/codexVoiceAnalystSettingsModel";

export function useVoiceRuntimeDraft(
  initial: VoiceAnalystDraftSettings,
  onCommandChange: () => void,
) {
  const [settings, updateSettings] = useState(initial);
  const [editingCommand, setEditingCommand] = useState(false);
  const defaultCommand = defaultAnalystRuntimeCommand(settings.runtime);

  // Replacing the draft (load, discard or runtime change) ends the current edit.
  const setSettings = useCallback((next: SetStateAction<VoiceAnalystDraftSettings>) => {
    setEditingCommand(false);
    updateSettings(next);
  }, []);

  // While editing, even an empty input is a draft: the user may be replacing all the text.
  const updateCommand = (command: string, editing: boolean) => {
    setEditingCommand(editing);
    updateSettings((current) => ({ ...current, command }));
    onCommandChange();
  };
  return {
    settings,
    setSettings,
    commandFields: {
      defaultCommand,
      useDefaultCommand: !editingCommand && !settings.command && !!defaultCommand,
      setCommand: (command: string) => updateCommand(command, true),
      setUseDefaultCommand: (enabled: boolean) =>
        updateCommand(enabled ? "" : defaultCommand, !enabled),
    },
  };
}
