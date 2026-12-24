import React from 'react';
import {
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '@/context/AuthContext';
import { useAppTheme } from '@/context/AppThemeContext';
import { VectorIcon, type VectorIconName } from '@/components/VectorIcon';
import { CallerAvatar } from '@/components/CallerAvatar';

export type AdminSidebarModalProps = {
  visible: boolean;
  onClose: () => void;
};

type NavItem = {
  id: string;
  title: string;
  subtitle?: string;
  icon: VectorIconName;
  badge?: string;
  badgeColor?: string;
  onPress: () => void;
};

type NavGroup = {
  sectionTitle: string;
  items: NavItem[];
};

export function AdminSidebarModal({ visible, onClose }: AdminSidebarModalProps) {
  const { user, logout } = useAuth();
  const { colors, mode } = useAppTheme();
  const isDark = mode === 'dark';

  const navigateTo = (action: () => void) => {
    onClose();
    setTimeout(() => {
      action();
    }, 150);
  };

  const handleLogout = () => {
    Alert.alert(
      'Sign Out',
      'Are you sure you want to sign out of the Vaani Admin portal?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Sign Out',
          style: 'destructive',
          onPress: () => {
            onClose();
            void logout();
          },
        },
      ]
    );
  };

  const navGroups: NavGroup[] = [
    {
      sectionTitle: 'DASHBOARDS & PULSE',
      items: [
        {
          id: 'overview',
          title: 'Live Overview',
          subtitle: 'Real-time CRM telemetry & pipeline',
          icon: 'overview',
          onPress: () => router.replace('/admin' as never),
        },
        {
          id: 'performance',
          title: 'Performance Command',
          subtitle: 'Productivity metrics & leaderboard',
          icon: 'performance',
          onPress: () => router.replace('/admin/performance' as never),
        },
        {
          id: 'pc-tracking',
          title: 'PC Work Tracking',
          subtitle: 'Active employee desktop monitoring',
          icon: 'briefcase',
          onPress: () =>
            router.push({
              pathname: '/admin/view',
              params: {
                path: '/pc-tracking/',
                title: 'PC Work Tracking',
                subtitle: 'Active desktop sessions & activity',
              },
            } as never),
        },
        {
          id: 'workforce-activity',
          title: 'Workforce Activity',
          subtitle: 'Live session status & timelines',
          icon: 'clock',
          onPress: () =>
            router.push({
              pathname: '/admin/view',
              params: {
                path: '/workforce-activity/',
                title: 'Workforce Activity',
                subtitle: 'Live shifts & status',
              },
            } as never),
        },
      ],
    },
    {
      sectionTitle: 'APPROVALS & WORKFORCE',
      items: [
        {
          id: 'approvals-hub',
          title: 'Approvals Hub',
          subtitle: 'Actionable leaves, corrections & leads',
          icon: 'tasks',
          badge: 'ACTION',
          badgeColor: '#10B981',
          onPress: () => router.replace('/admin/notifications' as never),
        },
        {
          id: 'leave-requests',
          title: 'Leave Requests',
          subtitle: 'Review & approve employee leaves',
          icon: 'check-circle',
          onPress: () =>
            router.replace({
              pathname: '/admin/notifications',
              params: { tab: 'leaves' },
            } as never),
        },
        {
          id: 'attendance-corrections',
          title: 'Attendance Corrections',
          subtitle: 'Discrepancy claims & shift reviews',
          icon: 'clock',
          onPress: () =>
            router.replace({
              pathname: '/admin/notifications',
              params: { tab: 'attendance' },
            } as never),
        },
        {
          id: 'attendance-all',
          title: 'Daily Attendance',
          subtitle: 'Workforce punch logs & history',
          icon: 'clock',
          onPress: () =>
            router.push({
              pathname: '/admin/view',
              params: {
                path: '/attendance/',
                title: 'Attendance Records',
                subtitle: 'Daily check-in logs & history',
              },
            } as never),
        },
        {
          id: 'notices',
          title: 'Company Notices',
          subtitle: 'Broadcasts & team announcements',
          icon: 'bullhorn',
          onPress: () => router.replace('/admin/notices' as never),
        },
      ],
    },
    {
      sectionTitle: 'LEADS & CALLING PIPELINE',
      items: [
        {
          id: 'pending-leads',
          title: 'Pending Leads',
          subtitle: 'Unassigned leads awaiting action',
          icon: 'leads',
          badge: 'PENDING',
          badgeColor: '#F59E0B',
          onPress: () =>
            router.replace({
              pathname: '/admin/notifications',
              params: { tab: 'leads' },
            } as never),
        },
        {
          id: 'all-leads',
          title: 'All Leads Directory',
          subtitle: 'Complete prospective pipeline',
          icon: 'leads',
          onPress: () =>
            router.push({
              pathname: '/admin/view',
              params: {
                path: '/leads/',
                title: 'Lead Directory',
                subtitle: 'All leads & pipeline filters',
              },
            } as never),
        },
        {
          id: 'lead-routing',
          title: 'Lead Routing',
          subtitle: 'Distribution rules & capacity',
          icon: 'user-plus',
          onPress: () =>
            router.push({
              pathname: '/admin/view',
              params: {
                path: '/leads/routing/',
                title: 'Lead Routing',
                subtitle: 'Distribution & capacity',
              },
            } as never),
        },
        {
          id: 'calls',
          title: 'Call Activity & Logs',
          subtitle: 'Call volume, durations & recordings',
          icon: 'phone',
          onPress: () =>
            router.push({
              pathname: '/admin/view',
              params: {
                path: '/calls/',
                title: 'Call Activity',
                subtitle: 'Call logs & recordings',
              },
            } as never),
        },
        {
          id: 'followups',
          title: 'Scheduled Follow-ups',
          subtitle: 'Upcoming caller callback tasks',
          icon: 'clock',
          onPress: () =>
            router.push({
              pathname: '/admin/view',
              params: {
                path: '/followups/',
                title: 'Follow-ups',
                subtitle: 'Scheduled callbacks',
              },
            } as never),
        },
        {
          id: 'fee-structures',
          title: 'Institute Fee Structures',
          subtitle: 'Upload & manage country/institute fees',
          icon: 'admission',
          onPress: () =>
            router.push({
              pathname: '/admin/view',
              params: {
                path: '/fee-structures/',
                title: 'Institute Fee Structures',
                subtitle: 'Country → Institute → Course fee sheets',
              },
            } as never),
        },
      ],
    },
    {
      sectionTitle: 'SYSTEM & SETTINGS',
      items: [
        {
          id: 'notifications-center',
          title: 'Notification Center',
          subtitle: 'All push alerts & history',
          icon: 'bullhorn',
          onPress: () => router.push('/notifications' as never),
        },
        {
          id: 'profile',
          title: 'Admin Profile',
          subtitle: 'Credentials & application preferences',
          icon: 'user',
          onPress: () => router.push('/profile' as never),
        },
      ],
    },
  ];

  return (
    <Modal
      visible={visible}
      animationType="fade"
      transparent
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        <Pressable style={styles.dismissArea} onPress={onClose} />

        <SafeAreaView
          style={[
            styles.drawerContainer,
            { backgroundColor: colors.surface, borderRightColor: colors.border },
          ]}
          edges={['top', 'bottom']}
        >
          {/* Drawer Top Header */}
          <View style={[styles.drawerHeader, { borderBottomColor: colors.border }]}>
            <View style={styles.userInfo}>
              <CallerAvatar size={42} />
              <View style={styles.userText}>
                <Text style={[styles.userName, { color: colors.text }]} numberOfLines={1}>
                  {user?.name || user?.username || 'Administrator'}
                </Text>
                <View style={styles.roleBadge}>
                  <Text style={styles.roleBadgeText}>
                    {user?.role === 'SUPER_ADMIN' ? 'SUPER ADMIN' : user?.role || 'ADMIN'}
                  </Text>
                </View>
              </View>
            </View>

            <Pressable
              onPress={onClose}
              style={({ pressed }) => [
                styles.closeButton,
                { backgroundColor: colors.surfaceMuted, opacity: pressed ? 0.7 : 1 },
              ]}
              hitSlop={8}
              accessibilityLabel="Close sidebar menu"
            >
              <VectorIcon name="close" size={18} color={colors.text} />
            </Pressable>
          </View>

          {/* Grouped Navigation Links */}
          <ScrollView
            style={styles.scrollList}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={false}
          >
            {navGroups.map((group) => (
              <View key={group.sectionTitle} style={styles.groupContainer}>
                <Text style={[styles.sectionTitle, { color: colors.muted }]}>
                  {group.sectionTitle}
                </Text>
                <View style={[styles.cardGroup, { backgroundColor: isDark ? '#141722' : '#F8FAFC' }]}>
                  {group.items.map((item, idx) => (
                    <Pressable
                      key={item.id}
                      onPress={() => navigateTo(item.onPress)}
                      style={({ pressed }) => [
                        styles.navRow,
                        idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
                        { opacity: pressed ? 0.65 : 1 },
                      ]}
                    >
                      <View style={[styles.navIconBox, { backgroundColor: colors.surfaceMuted }]}>
                        <VectorIcon name={item.icon} size={18} color={colors.primary} />
                      </View>
                      <View style={styles.navTextCol}>
                        <View style={styles.navTitleRow}>
                          <Text style={[styles.navTitle, { color: colors.text }]}>
                            {item.title}
                          </Text>
                          {item.badge ? (
                            <View
                              style={[
                                styles.itemBadge,
                                { backgroundColor: item.badgeColor || colors.primary },
                              ]}
                            >
                              <Text style={styles.itemBadgeText}>{item.badge}</Text>
                            </View>
                          ) : null}
                        </View>
                        {item.subtitle ? (
                          <Text style={[styles.navSubtitle, { color: colors.muted }]} numberOfLines={1}>
                            {item.subtitle}
                          </Text>
                        ) : null}
                      </View>
                      <VectorIcon name="chevron-right" size={14} color={colors.muted} />
                    </Pressable>
                  ))}
                </View>
              </View>
            ))}

            {/* Logout Action */}
            <Pressable
              onPress={handleLogout}
              style={({ pressed }) => [
                styles.logoutButton,
                { backgroundColor: '#FEE2E2', opacity: pressed ? 0.8 : 1 },
              ]}
            >
              <VectorIcon name="log-out" size={18} color="#DC2626" />
              <Text style={styles.logoutText}>Sign Out</Text>
            </Pressable>
          </ScrollView>
        </SafeAreaView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.45)',
    flexDirection: 'row',
  },
  dismissArea: {
    position: 'absolute',
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
  },
  drawerContainer: {
    width: '84%',
    maxWidth: 360,
    height: '100%',
    borderRightWidth: StyleSheet.hairlineWidth,
    elevation: 16,
    shadowColor: '#000',
    shadowOffset: { width: 4, height: 0 },
    shadowOpacity: 0.25,
    shadowRadius: 12,
  },
  drawerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  userInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
  },
  userText: {
    flex: 1,
  },
  userName: {
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  roleBadge: {
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(79, 70, 229, 0.12)',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    marginTop: 3,
  },
  roleBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#4F46E5',
    letterSpacing: 0.4,
  },
  closeButton: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollList: {
    flex: 1,
  },
  scrollContent: {
    padding: 14,
    paddingBottom: 40,
    gap: 16,
  },
  groupContainer: {
    gap: 6,
  },
  sectionTitle: {
    fontSize: 10.5,
    fontWeight: '700',
    letterSpacing: 0.8,
    paddingHorizontal: 4,
  },
  cardGroup: {
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(0, 0, 0, 0.06)',
  },
  navRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 10,
  },
  navIconBox: {
    width: 32,
    height: 32,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  navTextCol: {
    flex: 1,
  },
  navTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  navTitle: {
    fontSize: 13.5,
    fontWeight: '600',
  },
  navSubtitle: {
    fontSize: 11,
    marginTop: 1,
  },
  itemBadge: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 10,
  },
  itemBadgeText: {
    color: '#FFFFFF',
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 0.3,
  },
  logoutButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 11,
    borderRadius: 10,
    marginTop: 8,
  },
  logoutText: {
    color: '#DC2626',
    fontWeight: '700',
    fontSize: 13,
  },
});
