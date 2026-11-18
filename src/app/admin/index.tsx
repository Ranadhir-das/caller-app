import React from 'react';
import { Pressable, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { AdminWebView } from '@/components/AdminWebView';
import { CallerAvatar } from '@/components/CallerAvatar';

export default function AdminOverviewScreen() {
  return (
    <AdminWebView
      path="/analytics/overview/"
      title="Overview"
      subtitle="Live CRM Dashboard & Pipeline"
      rightAction={
        <Pressable
          onPress={() => router.push('/profile')}
          style={({ pressed }) => [styles.avatarButton, { opacity: pressed ? 0.7 : 1 }]}
          accessibilityLabel="Open profile"
        >
          <CallerAvatar size={34} />
        </Pressable>
      }
    />
  );
}

const styles = StyleSheet.create({
  avatarButton: {
    padding: 2,
  },
});
