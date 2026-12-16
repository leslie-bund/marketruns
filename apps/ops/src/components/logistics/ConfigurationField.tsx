import type { InputHTMLAttributes } from "react";

export default function ConfigurationField({ label, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return <label>{label}<input {...props} /></label>;
}
