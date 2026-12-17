import { useState, type PropsWithChildren, type ReactNode } from "react";
import { Modal, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { s } from "./styles";

export function Label({ children }: PropsWithChildren) {
  return <Text style={s.label}>{children}</Text>;
}

export function Field(props: React.ComponentProps<typeof TextInput>) {
  return <TextInput placeholderTextColor="#98A29A" {...props} style={[s.input, props.style]} />;
}

export function Button({
  title,
  onPress,
  secondary = false,
  danger = false,
  disabled = false,
  testID,
}: {
  title: string;
  onPress?: () => void;
  secondary?: boolean;
  /** Warning-action styling (disputes, destructive dev affordances). */
  danger?: boolean;
  disabled?: boolean;
  testID?: string;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={disabled ? undefined : onPress}
      disabled={disabled}
      accessibilityState={{ disabled }}
      style={[s.button, secondary && s.buttonSecondary, danger && (secondary ? s.buttonDangerSecondary : s.buttonDanger), disabled && { opacity: 0.45 }]}
    >
      <Text style={[s.buttonText, secondary && s.buttonTextSecondary, danger && secondary && s.buttonDangerTextSecondary]}>{title}</Text>
    </Pressable>
  );
}

export function Pill({ children, active = false }: PropsWithChildren<{ active?: boolean }>) {
  return (
    <View style={[s.pill, active && s.pillActive]}>
      <Text style={[s.pillText, active && s.pillTextActive]}>{children}</Text>
    </View>
  );
}

export function KeyValue({ label, value, strong = false }: { label: string; value: ReactNode; strong?: boolean }) {
  return (
    <View style={s.row}>
      <Text style={[s.muted, { flex: 1 }]}>{label}</Text>
      <Text style={[s.value, strong && s.valueStrong]}>{value}</Text>
    </View>
  );
}

export function OptionGroup<T extends string>({ value, options, onChange, disabled = false }: {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <View style={s.optionGroup}>
      {options.map((option) => (
        <Pressable
          key={option.value}
          accessibilityRole="button"
          accessibilityState={{ selected: value === option.value, disabled }}
          disabled={disabled}
          onPress={() => onChange(option.value)}
          style={[s.option, value === option.value && s.optionActive, disabled && { opacity: 0.45 }]}
        >
          <Text style={[s.optionText, value === option.value && s.optionTextActive]}>{option.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function ComboBox({ value, options, placeholder, onChange, disabled = false }: {
  value: string;
  options: readonly { value: string; label: string }[];
  placeholder: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open, disabled }}
        disabled={disabled}
        onPress={() => setOpen(true)}
        style={[s.input, s.comboBox, disabled && { opacity: 0.45 }]}
      >
        <Text style={value ? s.comboBoxValue : s.comboBoxPlaceholder}>{options.find((option) => option.value === value)?.label || value || placeholder}</Text>
        <Text style={s.comboBoxValue}>⌄</Text>
      </Pressable>
      <Modal visible={open} animationType="slide" transparent onRequestClose={() => setOpen(false)}>
        <View style={s.pickerBackdrop}>
          <Pressable style={s.pickerDismiss} onPress={() => setOpen(false)} />
          <View style={s.pickerSheet}>
            <ScrollView contentContainerStyle={s.pickerOptions} keyboardShouldPersistTaps="handled">
              {options.map((option) => (
                <Button
                  key={option.value}
                  title={option.label}
                  secondary={value !== option.value}
                  onPress={() => {
                    onChange(option.value);
                    setOpen(false);
                  }}
                />
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}
