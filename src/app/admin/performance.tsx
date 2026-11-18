import React from 'react';
import { AdminWebView } from '@/components/AdminWebView';

export default function AdminPerformanceScreen() {
  return (
    <AdminWebView
      path="/performance/"
      title="Performance"
      subtitle="Team Productivity & Metrics"
    />
  );
}
