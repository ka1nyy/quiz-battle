import { useState } from "react";
import { NAME_LIMIT } from "../protocol";

export function useName() {
  const [name, setName] = useState(() => localStorage.getItem("name") ?? "");
  const rememberName = () => localStorage.setItem("name", name.trim());
  return { name, setName, rememberName };
}

export function NameField({ name, onChange }: { name: string; onChange: (name: string) => void }) {
  return (
    <label className="field">
      Your name
      <input
        value={name}
        onChange={(event) => onChange(event.target.value)}
        maxLength={NAME_LIMIT}
        autoComplete="nickname"
        required
      />
    </label>
  );
}
