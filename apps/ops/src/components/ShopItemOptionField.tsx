import { useState } from "react";
import PagedOptionField from "./PagedOptionField";
import { ErrorState } from "./ops";
import { usePagedResource } from "../hooks/use-resource";
import { addQuery } from "../lib/format";
import type { ShopItemDictionaryEntry } from "../lib/types";

export default function ShopItemOptionField({ value, onChange, initialQuery = "", selectedLabel }: {
  value: string;
  onChange: (value: string) => void;
  initialQuery?: string;
  selectedLabel?: string;
}) {
  const [query, setQuery] = useState(initialQuery);
  const resource = usePagedResource<ShopItemDictionaryEntry>(addQuery("/ops/api/admin/shop-item-dictionary", { search: query.trim() || undefined }), 5);
  const options = (resource.data?.items ?? []).filter((entry) => entry.active).map((entry) => ({ value: entry.id, label: entry.name, description: entry.normalizedName }));
  return <div className="form-stack">
    <PagedOptionField
      label="Global Shop Item"
      options={options}
      value={value}
      onChange={onChange}
      selectedLabel={selectedLabel}
      emptyLabel="Add or activate a global Shop Item before creating a mapping."
      controls={{
        query,
        onQueryChange: setQuery,
        page: resource.page,
        onPageChange: (page) => resource.setPage(page),
        total: resource.data?.total ?? 0,
        loading: resource.loading,
      }}
    />
    {resource.error && <ErrorState title="Shop Item dictionary unavailable" error={resource.error} onRetry={resource.refresh} />}
  </div>;
}
