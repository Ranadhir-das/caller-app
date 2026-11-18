import React, { useRef } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { AdminWebView, type AdminWebViewHandle } from '@/components/AdminWebView';
import { useAppTheme } from '@/context/AppThemeContext';
import { VectorIcon } from '@/components/VectorIcon';

export default function AdminNoticesScreen() {
  const { colors } = useAppTheme();
  const webViewRef = useRef<AdminWebViewHandle>(null);

  const handleOpenCompose = () => {
    // Injects JS to open and scroll to the new notice compose panel in the webview
    const js = `
      (function() {
        var el = document.getElementById('new-notice-dialog');
        if (el) {
          el.hidden = false;
          el.scrollIntoView({ behavior: 'smooth', block: 'start' });
          var input = document.getElementById('notice-title');
          if (input) {
            input.focus();
          }
        }
      })();
      true;
    `;
    webViewRef.current?.injectJavaScript(js);
  };

  return (
    <AdminWebView
      ref={webViewRef}
      path="/notices/"
      title="Notices"
      subtitle="Broadcasts & Announcements"
      rightAction={
        <Pressable
          onPress={handleOpenCompose}
          style={({ pressed }) => [
            styles.createButton,
            { backgroundColor: colors.primary, opacity: pressed ? 0.8 : 1 },
          ]}
          accessibilityLabel="Post new notice"
        >
          <VectorIcon name="plus" size={16} color="#FFFFFF" />
          <Text style={styles.createButtonText}>New</Text>
        </Pressable>
      }
    />
  );
}

const styles = StyleSheet.create({
  createButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
  },
  createButtonText: {
    color: '#FFFFFF',
    fontWeight: '600',
    fontSize: 13,
  },
});
