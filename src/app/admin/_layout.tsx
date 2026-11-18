import React from 'react';
import { Tabs } from 'expo-router';
import { CallerTabBar } from '@/components/CallerTabBar';
import { VectorIcon } from '@/components/VectorIcon';

export const ADMIN_PRIMARY = '#4F46E5'; // Indigo accent
export const ADMIN_INACTIVE = '#C7D2FE';

export const unstable_settings = { initialRouteName: 'index' };

export default function AdminTabsLayout() {
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarStyle: {
          position: 'absolute',
          backgroundColor: 'transparent',
          borderTopWidth: 0,
          elevation: 0,
        },
      }}
      tabBar={(props) => (
        <CallerTabBar
          {...props}
          accent={ADMIN_PRIMARY}
          inactiveTint={ADMIN_INACTIVE}
        />
      )}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Overview',
          tabBarIcon: ({ color, size }) => (
            <VectorIcon name="overview" color={String(color)} size={size || 22} />
          ),
        }}
      />
      <Tabs.Screen
        name="performance"
        options={{
          title: 'Performance',
          tabBarIcon: ({ color, size }) => (
            <VectorIcon name="performance" color={String(color)} size={size || 22} />
          ),
        }}
      />
      <Tabs.Screen
        name="notices"
        options={{
          title: 'Notices',
          tabBarIcon: ({ color, size }) => (
            <VectorIcon name="bullhorn" color={String(color)} size={size || 22} />
          ),
        }}
      />
      <Tabs.Screen
        name="notifications"
        options={{
          title: 'Approvals',
          tabBarIcon: ({ color, size }) => (
            <VectorIcon name="tasks" color={String(color)} size={size || 22} />
          ),
        }}
      />
      <Tabs.Screen
        name="view"
        options={{
          href: null,
        }}
      />
    </Tabs>
  );
}
