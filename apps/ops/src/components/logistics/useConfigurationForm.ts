import { useState } from "react";

export default function useConfigurationForm<T>(initial: T) {
  const [value, setValue] = useState(initial);
  const update = <K extends keyof T>(key: K, next: T[K]) => setValue((current) => ({ ...current, [key]: next }));
  return { value, update };
}
