import React from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { AdminWebView } from '@/components/AdminWebView';

export default function AdminGenericViewScreen() {
  const params = useLocalSearchParams<{ path?: string; title?: string; subtitle?: string }>();
  const path = params.path ? decodeURIComponent(params.path) : '/analytics/overview/';
  const title = params.title ? decodeURIComponent(params.title) : 'Vaani CRM';
  const subtitle = params.subtitle ? decodeURIComponent(params.subtitle) : undefined;

  return (
    <AdminWebView
      path={path}
      title={title}
      subtitle={subtitle}
      showBackButton={true}
      onBackPress={() => {
        if (router.canGoBack()) {
          router.back();
        } else {
          router.replace('/admin' as never);
        }
      }}
    />
  );
}
