import { useState } from "react";
import { Check } from "lucide-react";
import { Pager, SearchField } from "./ops";
import { includesQuery } from "../lib/format";
import "./PagedOptionField.css";

export interface PagedOption {
  value: string;
  label: string;
  description?: string;
}

const PAGE_SIZE = 5;

export interface PagedOptionControls {
  query: string;
  onQueryChange: (query: string) => void;
  page: number;
  onPageChange: (page: number) => void;
  total: number;
  loading?: boolean;
}

function PagedOptions({ label, options, selectedValues, onSelect, disabled, emptyLabel, controls }: {
  label: string;
  options: readonly PagedOption[];
  selectedValues: readonly string[];
  onSelect: (value: string) => void;
  disabled: boolean;
  emptyLabel: string;
  controls?: PagedOptionControls;
}) {
  const [internalQuery, setInternalQuery] = useState("");
  const [internalPage, setInternalPage] = useState(0);
  const query = controls?.query ?? internalQuery;
  const filtered = controls ? options : options.filter((option) => includesQuery([option.label, option.description, option.value], query));
  const total = controls?.total ?? filtered.length;
  const requestedPage = controls?.page ?? internalPage;
  const page = Math.min(requestedPage, Math.max(0, Math.ceil(total / PAGE_SIZE) - 1));
  const items = controls ? options : filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const setPage = controls?.onPageChange ?? setInternalPage;
  return <fieldset className="paged-option-field" disabled={disabled}>
    <legend>{label}</legend>
    <SearchField label={`Search ${label}`} value={query} onChange={(value) => { if (controls) controls.onQueryChange(value); else { setInternalQuery(value); setInternalPage(0); } }} placeholder={`Search ${label.toLowerCase()}`} />
    <div className="paged-option-list" role="group" aria-label={`${label} options`}>
      {items.map((option) => {
        const selected = selectedValues.includes(option.value);
        return <button className={`paged-option${selected ? " selected" : ""}`} type="button" key={option.value} aria-pressed={selected} onClick={() => onSelect(option.value)}>
          <span><strong>{option.label}</strong>{option.description && <small>{option.description}</small>}</span>
          {selected && <Check size={16} aria-hidden="true" />}
        </button>;
      })}
      {items.length === 0 && <p className="paged-option-empty">{controls?.loading ? "Loading options…" : query ? "No options match your search." : emptyLabel}</p>}
    </div>
    <Pager data={{ items: [...items], total }} page={page} setPage={setPage} pageSize={PAGE_SIZE} />
  </fieldset>;
}

export default function PagedOptionField({ label, options, value, onChange, disabled = false, emptyLabel = "No options available.", clearLabel, controls, selectedLabel }: {
  label: string;
  options: readonly PagedOption[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  emptyLabel?: string;
  clearLabel?: string;
  controls?: PagedOptionControls;
  selectedLabel?: string;
}) {
  const selected = options.find((option) => option.value === value);
  return <div className="paged-option-wrapper">
    {value && <div className="paged-option-current"><span>Selected</span><strong>{selected?.label ?? selectedLabel ?? value}</strong>{clearLabel && <button type="button" disabled={disabled} onClick={() => onChange("")}>{clearLabel}</button>}</div>}
    {!value && clearLabel && <div className="paged-option-current"><span>Selected</span><strong>{clearLabel}</strong></div>}
    <PagedOptions label={label} options={options} selectedValues={value ? [value] : []} onSelect={onChange} disabled={disabled} emptyLabel={emptyLabel} controls={controls} />
  </div>;
}

export function PagedMultiOptionField({ label, options, values, onChange, disabled = false, emptyLabel = "No options available." }: {
  label: string;
  options: readonly PagedOption[];
  values: readonly string[];
  onChange: (values: string[]) => void;
  disabled?: boolean;
  emptyLabel?: string;
}) {
  return <div className="paged-option-wrapper">
    <div className="paged-option-current"><span>Selected</span><strong>{values.length} {label.toLowerCase()}</strong></div>
    <PagedOptions label={label} options={options} selectedValues={values} onSelect={(value) => onChange(values.includes(value) ? values.filter((entry) => entry !== value) : [...values, value])} disabled={disabled} emptyLabel={emptyLabel} />
  </div>;
}
