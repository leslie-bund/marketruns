import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Button, Card, ComboBox, Field, Label, OptionGroup, colors, s } from "../../ui";
import { normalizeSellerPackaging, validateSellerPackaging } from "./logistics";
import type {
  BagCategoryOption,
  HistoricalPackagingRecommendation,
  SellerPackagingFormValue,
  SellerPackagingSubmission,
  SellerSubmissionMethod,
} from "./types";

const submissionOptions: readonly { value: SellerSubmissionMethod; label: string }[] = [
  { value: "runner-pickup", label: "Runner pickup" },
  { value: "seller-self-submit", label: "Seller self-submit" },
];

export type SellerPackagingFormProps = {
  value: SellerPackagingFormValue;
  bagCategories: readonly BagCategoryOption[];
  onChange: (value: SellerPackagingFormValue) => void;
  onSubmit: (value: SellerPackagingSubmission) => void;
  historicalRecommendation?: HistoricalPackagingRecommendation;
  pending?: boolean;
  disabled?: boolean;
  submitLabel?: string;
};

export function SellerPackagingForm({
  value,
  bagCategories,
  onChange,
  onSubmit,
  historicalRecommendation,
  pending = false,
  disabled = false,
  submitLabel = "Save packaging",
}: SellerPackagingFormProps) {
  const [showErrors, setShowErrors] = useState(false);
  const errors = showErrors ? validateSellerPackaging(value) : {};
  const controlsDisabled = pending || disabled;
  const recommendationCategory = historicalRecommendation
    ? bagCategories.find((category) => category.value === historicalRecommendation.bagCategory)?.label ?? historicalRecommendation.bagCategory
    : null;

  const submit = () => {
    setShowErrors(true);
    const normalized = normalizeSellerPackaging(value);
    if (normalized) onSubmit(normalized);
  };

  return (
    <Card>
      <Text style={s.sectionTitle}>Packaging</Text>
      {historicalRecommendation ? (
        <View style={styles.recommendation}>
          <Text style={s.label}>{historicalRecommendation.label ?? "Recommended from your packaging history"}</Text>
          <Text style={s.body}>{historicalRecommendation.bagCount} × {recommendationCategory}</Text>
          <Button
            title="Use recommendation"
            secondary
            disabled={controlsDisabled}
            onPress={() => onChange({
              ...value,
              bagCategory: historicalRecommendation.bagCategory,
              bagCount: String(historicalRecommendation.bagCount),
            })}
          />
        </View>
      ) : null}
      <View>
        <Label>Bag category</Label>
        <ComboBox
          value={value.bagCategory}
          options={bagCategories}
          placeholder="Choose a category"
          disabled={controlsDisabled}
          onChange={(bagCategory) => onChange({ ...value, bagCategory })}
        />
        {errors.bagCategory ? <Text style={styles.error} accessibilityLiveRegion="polite">{errors.bagCategory}</Text> : null}
      </View>
      <View>
        <Label>Number of bags</Label>
        <Field
          value={value.bagCount}
          onChangeText={(bagCount) => onChange({ ...value, bagCount })}
          keyboardType="number-pad"
          placeholder="0"
          editable={!controlsDisabled}
          accessibilityLabel="Number of bags"
        />
        {errors.bagCount ? <Text style={styles.error} accessibilityLiveRegion="polite">{errors.bagCount}</Text> : null}
      </View>
      <View>
        <Label>How will the bags reach the runner?</Label>
        <OptionGroup
          value={value.submissionMethod}
          options={submissionOptions}
          disabled={controlsDisabled}
          onChange={(submissionMethod) => onChange({ ...value, submissionMethod })}
        />
        {errors.submissionMethod ? <Text style={styles.error} accessibilityLiveRegion="polite">{errors.submissionMethod}</Text> : null}
      </View>
      <Button
        title={pending ? "Saving packaging…" : submitLabel}
        disabled={controlsDisabled}
        onPress={submit}
      />
    </Card>
  );
}

const styles = StyleSheet.create({
  recommendation: {
    gap: 8,
    padding: 12,
    borderRadius: 12,
    backgroundColor: "#EDF3EE",
  },
  error: {
    color: colors.orange,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 5,
  },
});
