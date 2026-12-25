'use client';

import { Select } from '@/components/ui';
import { DIRECTOR_PRESETS, type DirectorPreset } from '@/lib/director';

interface PresetSelectorProps {
  value: string;
  onChange: (preset: DirectorPreset) => void;
  disabled?: boolean;
}

export function PresetSelector({ value, onChange, disabled }: PresetSelectorProps) {
  return (
    <Select
      value={value}
      onChange={(e) => {
        const preset = DIRECTOR_PRESETS.find((p) => p.id === e.target.value);
        if (preset) onChange(preset);
      }}
      disabled={disabled}
    >
      {DIRECTOR_PRESETS.map((preset) => (
        <option key={preset.id} value={preset.id}>
          {preset.icon} {preset.name}
        </option>
      ))}
    </Select>
  );
}
