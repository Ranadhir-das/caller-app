import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AdminWebView } from '@/components/AdminWebView';
import { useAppTheme } from '@/context/AppThemeContext';
import { NotificationIcon } from '@/components/NotificationIcon';

type AdminTab = 'leaves' | 'attendance' | 'leads';

export default function AdminTasksScreen() {
  const params = useLocalSearchParams<{ tab?: string }>();
  const { colors } = useAppTheme();
  const [selectedTab, setSelectedTab] = useState<AdminTab>('leaves');

  useEffect(() => {
    if (params.tab === 'attendance') {
      setSelectedTab('attendance');
    } else if (params.tab === 'leads') {
      setSelectedTab('leads');
    } else if (params.tab === 'leaves') {
      setSelectedTab('leaves');
    }
  }, [params.tab]);

  const tabConfig = {
    leaves: {
      path: '/leave/?status=PENDING',
      title: 'Leave Requests',
      subtitle: 'Pending employee applications to review & approve',
    },
    attendance: {
      path: '/attendance/corrections/?status=PENDING',
      title: 'Attendance Corrections',
      subtitle: 'Pending shift claims & punch discrepancies',
    },
    leads: {
      path: '/leads/?status=PENDING',
      title: 'Pending Leads',
      subtitle: 'Unassigned prospective leads awaiting action',
    },
  }[selectedTab];

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: colors.surface }]} edges={['top']}>
      {/* Actionable Approvals Segment Bar */}
      <View style={[styles.segmentBar, { backgroundColor: colors.surface, borderBottomColor: colors.border }]}>
        <Pressable
          onPress={() => setSelectedTab('leaves')}
          style={[
            styles.segmentItem,
            selectedTab === 'leaves' && {
              backgroundColor: colors.primary,
            },
          ]}
        >
          <Text
            style={[
              styles.segmentText,
              { color: selectedTab === 'leaves' ? '#FFFFFF' : colors.muted },
            ]}
          >
            Leaves
          </Text>
        </Pressable>

        <Pressable
          onPress={() => setSelectedTab('attendance')}
          style={[
            styles.segmentItem,
            selectedTab === 'attendance' && {
              backgroundColor: colors.primary,
            },
          ]}
        >
          <Text
            style={[
              styles.segmentText,
              { color: selectedTab === 'attendance' ? '#FFFFFF' : colors.muted },
            ]}
          >
            Attendance
          </Text>
        </Pressable>

        <Pressable
          onPress={() => setSelectedTab('leads')}
          style={[
            styles.segmentItem,
            selectedTab === 'leads' && {
              backgroundColor: colors.primary,
            },
          ]}
        >
          <Text
            style={[
              styles.segmentText,
              { color: selectedTab === 'leads' ? '#FFFFFF' : colors.muted },
            ]}
          >
            Pending Leads
          </Text>
        </Pressable>
      </View>

      {/* Embedded View with Notification Center Icon */}
      <AdminWebView
        key={selectedTab}
        path={tabConfig.path}
        title={tabConfig.title}
        subtitle={tabConfig.subtitle}
        safeAreaEdges={[]}
        rightAction={
          <Pressable
            onPress={() => router.push('/notifications')}
            style={({ pressed }) => [
              styles.bellButton,
              { backgroundColor: colors.surfaceMuted, opacity: pressed ? 0.7 : 1 },
            ]}
            accessibilityLabel="Open notification center"
            hitSlop={8}
          >
            <NotificationIcon color={colors.primary} size={20} />
          </Pressable>
        }
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  segmentBar: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 10,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  segmentItem: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentText: {
    fontSize: 12,
    fontWeight: '600',
  },
  bellButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
