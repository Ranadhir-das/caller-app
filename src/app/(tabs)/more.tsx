import { useEffect, useRef, useState } from 'react';
import { router } from 'expo-router';
import { Alert, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CallerAvatar } from '@/components/CallerAvatar';
import { canUseApostille } from '@/services/apostille';
import { useAuth } from '@/context/AuthContext';
import { useDialerSession } from '@/context/DialerSessionContext';
import { useAppStyles, type AppColors } from '@/context/AppThemeContext';
import { useNotificationUnreadCount } from '@/hooks/useNotificationUnreadCount';
import { unreadBadge } from '@/services/notificationCenter';
import { NotificationIcon } from '@/components/NotificationIcon';
import {
  getRecordingSyncSnapshot,
  subscribeRecordingSync,
} from '@/services/recordingSyncEngine';

export default function MoreScreen() {
  const styles = useAppStyles(createStyles);
  const { user, logout } = useAuth();
  const { stopSession } = useDialerSession();
  const unread = useNotificationUnreadCount();
  const [recSnap, setRecSnap] = useState(() => getRecordingSyncSnapshot());
  const [busy, setBusy] = useState(false);
  const signingOut = useRef(false);

  useEffect(() => {
    return subscribeRecordingSync(() => setRecSnap(getRecordingSyncSnapshot()));
  }, []);
  const signOut = async () => {
    if (signingOut.current) return;
    signingOut.current = true;
    setBusy(true);
    try {
      await logout();
      stopSession();
      router.replace('/login');
    } catch {
      Alert.alert('Could not log out', 'Please try again.');
    } finally { signingOut.current = false; setBusy(false); }
  };
  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.title}>More</Text>
        <Text style={styles.subtitle}>Your account and app preferences.</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Open my profile" style={[styles.card, styles.profileCard]} onPress={() => router.push('/profile')}>
          <CallerAvatar size={56} />
          <View style={{ flex: 1 }}>
            <Text style={styles.name}>{user?.name?.trim() || user?.username || 'Caller'}</Text>
            <Text style={styles.subtitle}>{user?.role?.replace(/_/g, ' ') || 'Caller'}</Text>
          </View>
          <View style={styles.chevron} />
        </Pressable>
        <Text style={styles.groupTitle}>ACCOUNT</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={`Notifications, ${unread} unread`} style={styles.card} onPress={() => router.push('/notifications')}>
          <View style={styles.menuIcon}><NotificationIcon size={23} color={styles.menuLetter.color} /></View>
          <View style={{ flex: 1 }}><Text style={styles.name}>Notifications</Text><Text style={styles.subtitle}>Your lead assignment updates</Text></View>
          {unread > 0 && <Text style={styles.badge}>{unreadBadge(unread)}</Text>}
          <View style={styles.chevron} />
        </Pressable>
        {Platform.OS === 'android' && (
          <Pressable
            accessibilityRole="button"
            style={({ pressed }) => [styles.card, pressed && styles.pressed]}
            onPress={() => router.push('/recording-sync' as never)}
          >
            <View style={styles.menuIcon}><Text style={styles.menuLetter}>🎙️</Text></View>
            <View style={{ flex: 1 }}>
              <Text style={styles.name}>Call Recording &amp; Sync</Text>
              <Text style={styles.subtitle}>
                {recSnap.syncReady
                  ? recSnap.pendingCount > 0
                    ? `${recSnap.pendingCount} recording(s) waiting to sync`
                    : 'Auto-sync active • Tap to sync manually'
                  : '1-tap setup • Auto-sync call recordings'}
              </Text>
            </View>
            {recSnap.pendingCount > 0 ? (
              <Text style={styles.badge}>{recSnap.pendingCount}</Text>
            ) : null}
            <View style={styles.chevron} />
          </Pressable>
        )}
        {canUseApostille(user) && <Pressable accessibilityRole="button" style={styles.card} onPress={() => router.push('/apostille-leads' as never)}>
          <View style={styles.menuIcon}><Text style={styles.menuLetter}>A</Text></View>
          <View style={{ flex: 1 }}><Text style={styles.name}>Apostille Leads</Text><Text style={styles.subtitle}>Document enquiries, calls and follow-ups</Text></View><View style={styles.chevron} />
        </Pressable>}
        {([
          ['Institute Fee Structures', 'Browse fees by Country → Institute → Course', '/fee-structures'],
          ['Employee Quizzes', 'Assigned tests, AI exams & leaderboard', '/quizzes'],
          ['Calling Performance', 'Calls, talk-time duration and daily trends', '/performance'],
          ['Work Activity & Sessions', 'Track work sessions, breaks and hours', '/activity'],
          ['Counselling', 'Record walk-in or Google Meet counselling', '/counselling'],
          ['Employee workspace', 'Leave, attendance and daily work', '/employee'],
          ['My Profile', 'Account details and profile photo', '/profile'],
          ['Settings', 'Appearance and app preferences', '/settings'],
        ] as const).map(([title, subtitle, route]) => (
          // '/employee' is the NativeTabs group root (like '/(tabs)' elsewhere) — typed-routes
          // doesn't recognize it as a plain named-folder group, but it's what actually resolves.
          <Pressable key={route} accessibilityRole="button" style={({ pressed }) => [styles.card, pressed && styles.pressed]} onPress={() => router.push(route as never)}>
            <View style={styles.menuIcon}><Text style={styles.menuLetter}>{title === "Institute Fee Structures" ? "🏛️" : title === "Employee Quizzes" ? "🧠" : title === "Calling Performance" ? "📊" : title === "Settings" ? "S" : title === "Counselling" ? "📋" : title === "Work Activity & Sessions" ? "⏱️" : "P"}</Text></View>
            <View style={{ flex: 1 }}><Text style={styles.name}>{title}</Text><Text style={styles.subtitle}>{subtitle}</Text></View>
            <View style={styles.chevron} />
          </Pressable>
        ))}
        <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy, busy }} disabled={busy} style={({ pressed }) => [styles.card, pressed && styles.pressed]} onPress={signOut}>
          <View style={{ flex: 1 }}><Text style={styles.logout}>{busy ? 'Logging out...' : 'Logout'}</Text><Text style={styles.subtitle}>Attendance check-out and sign out</Text></View>
          <View style={styles.chevron} />
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

const createStyles = (colors: AppColors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { padding: 20, paddingBottom: 110, gap: 12 },
  title: { color: colors.text, fontSize: 28, fontWeight: '700' },
  subtitle: { color: colors.muted, fontSize: 14, marginTop: 5, lineHeight: 21 },
  card: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: 16, padding: 18, flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 76 },
  name: { color: colors.text, fontSize: 17, fontWeight: '600' },
  logout: { color: colors.danger, fontSize: 17, fontWeight: '600' },
  chevron: { width: 9, height: 9, borderTopWidth: 2, borderRightWidth: 2, borderColor: colors.muted, transform: [{ rotate: '45deg' }], marginRight: 4 },
  profileCard: { backgroundColor: colors.accentSoft, paddingVertical: 26, marginBottom: 10 },
  groupTitle: { color: colors.muted, fontSize: 12, fontWeight: '700', letterSpacing: 2, marginVertical: 8 },
  menuIcon: { width: 42, height: 42, borderRadius: 12, backgroundColor: colors.accentSoft, alignItems: 'center', justifyContent: 'center' },
  menuLetter: { color: colors.accent, fontSize: 18, fontWeight: '700' },
  pressed: { backgroundColor: colors.surfaceMuted },
  badge: { backgroundColor: colors.accent, color: '#fff', borderRadius: 14, paddingHorizontal: 8, paddingVertical: 4, fontWeight: '700', overflow: 'hidden' },
});
