import { useState } from "react";
import { StyleSheet, Text } from "react-native";
import { Button, Card, Field, Label, colors, s } from "../../ui";
import { isCustodyShortCodeComplete, normalizeCustodyShortCode } from "./logistics";
import type { CustodyCodeKind } from "./types";

export type ShortCodeCustodyEntryProps = {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (code: string) => void;
  kind?: CustodyCodeKind;
  codeLength?: number;
  pending?: boolean;
  disabled?: boolean;
  error?: string;
  title?: string;
  submitLabel?: string;
};

export function ShortCodeCustodyEntry({
  value,
  onChange,
  onSubmit,
  kind = "numeric",
  codeLength = 6,
  pending = false,
  disabled = false,
  error,
  title = "Custody short code",
  submitLabel = "Verify custody code",
}: ShortCodeCustodyEntryProps) {
  const [showError, setShowError] = useState(false);
  const complete = isCustodyShortCodeComplete(value, kind, codeLength);
  const validationError = showError && !complete
    ? `Enter the ${codeLength}-${kind === "numeric" ? "digit" : "character"} short code.`
    : null;

  const submit = () => {
    setShowError(true);
    if (complete) onSubmit(value);
  };

  return (
    <Card>
      <Text style={s.sectionTitle}>{title}</Text>
      <Text style={s.body}>
        Enter the short code for this custody transfer. Permanent bag and parcel tag IDs are not custody codes.
      </Text>
      <Label>{kind === "numeric" ? `${codeLength}-digit code` : `${codeLength}-character code`}</Label>
      <Field
        value={value}
        onChangeText={(next) => onChange(normalizeCustodyShortCode(next, kind, codeLength))}
        keyboardType={kind === "numeric" ? "number-pad" : "default"}
        autoCapitalize={kind === "alphanumeric" ? "characters" : "none"}
        autoCorrect={false}
        maxLength={codeLength}
        placeholder={kind === "numeric" ? "0".repeat(codeLength) : "A".repeat(codeLength)}
        editable={!pending && !disabled}
        accessibilityLabel="Custody short code"
        accessibilityHint={`For this transfer only; not a permanent tag ID. ${codeLength} ${kind === "numeric" ? "digits" : "characters"}.`}
        onSubmitEditing={submit}
      />
      {error ?? validationError ? (
        <Text style={styles.error} accessibilityLiveRegion="polite">{error ?? validationError}</Text>
      ) : null}
      <Button
        title={pending ? "Verifying…" : submitLabel}
        disabled={pending || disabled}
        onPress={submit}
      />
    </Card>
  );
}

const styles = StyleSheet.create({
  error: {
    color: colors.orange,
    fontSize: 12,
    lineHeight: 18,
  },
});
