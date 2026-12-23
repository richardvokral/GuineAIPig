'use client';

import { useId, type ReactNode } from 'react';
import type { DeviceOption } from '@guineaipig/protocol';

/** Pole administrace: popisek, prvek a nápověda. */
export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string | undefined;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {hint && <p className="hint">{hint}</p>}
    </div>
  );
}

/** Výběr s volbou „nenastaveno“; hodnota mimo seznam se neztratí. */
export function Choice({
  id,
  value,
  empty,
  options,
  onChange,
}: {
  id: string;
  value: string;
  /** Popis volby „nenastaveno“. */
  empty: string;
  options: DeviceOption[];
  onChange: (value: string) => void;
}) {
  const known = value === '' || options.some((option) => option.id === value);
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{empty}</option>
      {!known && <option value={value}>{value} (není v seznamu)</option>}
      {options.map((option) => (
        <option key={option.id} value={option.id}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

/** Pošle změnu backendu a vrátí nový stav; chybu vyhodí jako text pro správce. */
export async function postJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

export const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
