import { useState } from "react";

export function ChartTitle({
  name,
  disabled,
  onSave,
}: {
  name: string;
  disabled: boolean;
  onSave?: (value: string) => void;
}) {
  const [draft, setDraft] = useState<string>();
  if (!onSave) return <>{name}</>;
  if (draft === undefined)
    return (
      <button
        className="run-notes-trigger chart-title"
        type="button"
        disabled={disabled}
        title="Click to rename"
        onClick={() => setDraft(name)}
      >
        {name}
      </button>
    );
  return (
    <input
      className="chart-title-input"
      autoFocus
      aria-label="Chart title"
      value={draft}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") {
          setDraft(undefined);
          e.preventDefault();
        } else if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      onBlur={() => {
        setDraft(undefined);
        const next = draft.trim();
        if (next && next !== name) onSave(next);
      }}
    />
  );
}
