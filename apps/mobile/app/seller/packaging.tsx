import { useEffect, useRef, useState } from "react";
import { useLocalSearchParams } from "expo-router";
import { Text } from "react-native";
import {
  getProductPackaging,
  saveProductPackaging,
  usePoll,
  type ProductPackagingResponse,
} from "../../src/api";
import { SellerPackagingForm, packagingResponseToFormValue } from "../../src/features/logistics";
import type { SellerPackagingFormValue, SellerPackagingSubmission } from "../../src/features/logistics";
import { Button, Card, Page, s } from "../../src/ui";

const emptyForm: SellerPackagingFormValue = {
  bagCategory: "",
  bagCount: "",
  submissionMethod: "runner-pickup",
};

export default function SellerPackaging() {
  const params = useLocalSearchParams<{ productId?: string }>();
  const productId = typeof params.productId === "string" ? params.productId.trim() : "";
  const packaging = usePoll(() => productId ? getProductPackaging(productId) : Promise.resolve(null), 60000);
  const [current, setCurrent] = useState<ProductPackagingResponse | null>(null);
  const [value, setValue] = useState<SellerPackagingFormValue>(emptyForm);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const dirty = useRef(false);

  useEffect(() => {
    setCurrent(null);
    setValue(emptyForm);
    setSaveError(null);
    setSaved(false);
    dirty.current = false;
  }, [productId]);

  useEffect(() => {
    if (!packaging.data) return;
    setCurrent(packaging.data);
    if (!dirty.current) setValue(packagingResponseToFormValue(packaging.data));
  }, [packaging.data]);

  const change = (next: SellerPackagingFormValue) => {
    dirty.current = true;
    setSaved(false);
    setSaveError(null);
    setValue(next);
  };

  const save = async (submission: SellerPackagingSubmission) => {
    if (!productId || saving) return;
    setSaving(true);
    setSaveError(null);
    setSaved(false);
    try {
      const response = await saveProductPackaging(productId, {
        bagCategoryId: submission.bagCategory,
        bagCount: submission.bagCount,
        submissionMethod: submission.submissionMethod,
      });
      dirty.current = false;
      setCurrent(response);
      setValue(packagingResponseToFormValue(response));
      setSaved(true);
      packaging.refresh();
    } catch (error) {
      setSaveError(`Could not save packaging: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setSaving(false);
    }
  };

  const activeCategoryId = current?.packaging?.snapshot.bagCategoryId;
  const bagCategories = (current?.bagCategories ?? [])
    .filter((category) => category.active || category.id === activeCategoryId)
    .map((category) => ({
      value: category.id,
      label: `${category.name} · up to ${category.maxWeightKg} kg${category.active ? "" : " (inactive)"}`,
    }));
  const recommendation = current?.historicalRecommendation;
  const recommendationAvailable = recommendation
    ? current?.bagCategories.some((category) => category.id === recommendation.bagCategoryId && category.active) ?? false
    : false;

  return (
    <Page title="Packaging">
      {!productId ? <Card><Text style={s.body}>No Product selected. Open packaging from a seller Product.</Text></Card> : null}
      {productId && packaging.error && !current ? (
        <Card>
          <Text style={s.body}>Could not load packaging: {packaging.error}</Text>
          <Button title="Retry" secondary onPress={packaging.refresh} />
        </Card>
      ) : null}
      {productId && !packaging.error && !current ? <Card><Text style={s.body}>Loading packaging…</Text></Card> : null}
      {current ? (
        <>
          {packaging.error ? <Card><Text style={s.body}>Refresh failed: {packaging.error} Your loaded packaging is still shown.</Text><Button title="Retry refresh" secondary onPress={packaging.refresh} /></Card> : null}
          {saveError ? <Card><Text style={s.body}>{saveError}</Text></Card> : null}
          {saved ? <Card><Text style={s.body}>Packaging saved by the server.</Text></Card> : null}
          {bagCategories.length === 0 ? <Card><Text style={s.body}>No Bag Categories are available. Packaging cannot be saved yet.</Text></Card> : null}
          <SellerPackagingForm
            value={value}
            bagCategories={bagCategories}
            onChange={change}
            onSubmit={(submission) => void save(submission)}
            {...(recommendation && recommendationAvailable ? {
              historicalRecommendation: {
                bagCategory: recommendation.bagCategoryId,
                bagCount: recommendation.bagCount,
                ...(recommendation.label === undefined ? {} : { label: recommendation.label }),
              },
            } : {})}
            pending={saving}
            disabled={bagCategories.length === 0}
          />
        </>
      ) : null}
    </Page>
  );
}
