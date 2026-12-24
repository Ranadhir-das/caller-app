import { useRef } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useAppStyles, useAppTheme, AppColors } from '@/context/AppThemeContext';
import { useKeyboardField } from '@/components/KeyboardAwareContainer';

export const makeStyles = (c: AppColors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: c.background },
  content: { padding: 16, gap: 14, paddingBottom: 110 },
  title: { fontSize: 20, fontWeight: '800', color: c.text, letterSpacing: -0.2 },
  heading: { fontSize: 17, fontWeight: '700', color: c.text },
  label: { fontSize: 14, fontWeight: '600', color: c.text },
  subtitle: { fontSize: 13, lineHeight: 19, color: c.muted },
  card: {
    padding: 16,
    borderRadius: 16,
    backgroundColor: c.surface,
    gap: 12,
    borderWidth: 1,
    borderColor: c.border,
  },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  button: {
    backgroundColor: c.primary,
    paddingVertical: 13,
    paddingHorizontal: 16,
    borderRadius: 12,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonText: { color: c.onPrimary, fontWeight: '700', fontSize: 14 },
  input: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: c.border,
    color: c.text,
    backgroundColor: c.background,
    fontSize: 15,
  },
  dateInput: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  calendarIcon: { fontSize: 16 },
  profileCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    padding: 16,
    borderRadius: 16,
    backgroundColor: c.accentSoft,
    borderWidth: 1,
    borderColor: c.border,
  },
  chevron: { width: 9, height: 9, borderTopWidth: 2, borderRightWidth: 2, borderColor: c.muted, transform: [{ rotate: '45deg' }], marginRight: 4 },
  actionsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  actionCard: {
    flexGrow: 1,
    flexBasis: '29%',
    minWidth: 95,
    paddingHorizontal: 6,
    paddingVertical: 12,
    borderRadius: 14,
    backgroundColor: c.surface,
    borderWidth: 1,
    borderColor: c.border,
    gap: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionCardPressed: { backgroundColor: c.surfaceMuted },
  actionIcon: { width: 42, height: 42, borderRadius: 12, backgroundColor: c.accentSoft, alignItems: 'center', justifyContent: 'center' },
  actionIconText: { fontSize: 20 },
  actionTitle: { fontSize: 12, fontWeight: '700', letterSpacing: -0.2, color: c.text, textAlign: 'center' },
  actionSubtitle: { fontSize: 11, color: c.muted, textAlign: 'center' },
});

export function ActionButton({ title, onPress, busy }: { title: string; onPress: () => void; busy: boolean }) {
  const styles = useAppStyles(makeStyles);
  return <Pressable accessibilityRole="button" disabled={busy} onPress={onPress} style={[styles.button, busy && { opacity: 0.6 }]}><Text style={styles.buttonText}>{title}</Text></Pressable>;
}

import { NoteInputWithVoice } from '@/components/NoteInputWithVoice';

export function FormInput({
  label,
  value,
  onChangeText,
  multiline,
  placeholder,
  withVoice,
  error,
}: {
  label: string;
  value: string;
  onChangeText: (s: string) => void;
  multiline?: boolean;
  placeholder?: string;
  withVoice?: boolean;
  error?: string;
}) {
  const styles = useAppStyles(makeStyles);
  const { colors, mode } = useAppTheme();
  const { reveal } = useKeyboardField();
  const fieldRef = useRef<View>(null);

  if (multiline || withVoice) {
    return (
      <NoteInputWithVoice
        label={label}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        multiline={multiline}
        error={error}
      />
    );
  }

  return (
    <View ref={fieldRef} style={{ gap: 6 }}>
      {!!label && <Text style={styles.label}>{label}</Text>}
      <TextInput
        accessibilityLabel={label || placeholder}
        placeholder={placeholder}
        style={[styles.input, !!error && { borderColor: colors.danger }]}
        value={value}
        onChangeText={onChangeText}
        onFocus={() => reveal(fieldRef.current)}
        multiline={false}
        keyboardAppearance={mode}
        placeholderTextColor={colors.placeholder}
        autoCapitalize="none"
      />
      {!!error && <Text style={{ color: colors.danger, fontSize: 12 }}>{error}</Text>}
    </View>
  );
}

export const isoDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const showDate = (d: Date) => d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

export function DateField({ label, value, onPress }: { label: string; value: Date | null; onPress: () => void }) {
  const styles = useAppStyles(makeStyles);
  const { colors } = useAppTheme();
  return <View style={{ gap: 6 }}><Text style={styles.label}>{label}</Text><Pressable accessibilityRole="button" accessibilityLabel={label} style={[styles.input, styles.dateInput]} onPress={onPress}><Text style={{ color: value ? colors.text : colors.placeholder, fontSize: 15 }}>{value ? showDate(value) : 'Select date'}</Text><Text style={styles.calendarIcon}>📅</Text></Pressable></View>;
}
