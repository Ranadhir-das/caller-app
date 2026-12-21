import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ActivityIndicator,
  BackHandler,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { WebView, type WebViewNavigation } from 'react-native-webview';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '@/context/AuthContext';
import { useAppTheme } from '@/context/AppThemeContext';
import { apiRequest, getCrmBaseUrl } from '@/services/api';
import { VectorIcon } from '@/components/VectorIcon';
import { AdminSidebarModal } from '@/components/AdminSidebarModal';

export type AdminWebViewHandle = {
  reload: () => void;
  injectJavaScript: (script: string) => void;
};

export type AdminWebViewProps = {
  path: string;
  title: string;
  subtitle?: string;
  rightAction?: React.ReactNode;
  safeAreaEdges?: ('top' | 'right' | 'bottom' | 'left')[];
  injectedJavaScript?: string;
  onNavigationStateChange?: (navState: WebViewNavigation) => void;
  showBackButton?: boolean;
  onBackPress?: () => void;
};

export const AdminWebView = forwardRef<AdminWebViewHandle, AdminWebViewProps>(
  function AdminWebView(
    {
      path,
      title,
      subtitle,
      rightAction,
      safeAreaEdges = ['top'],
      injectedJavaScript,
      onNavigationStateChange,
      showBackButton = false,
      onBackPress,
    },
    ref
  ) {
    const { token } = useAuth();
    const { colors, mode } = useAppTheme();
    const webViewRef = useRef<WebView>(null);
    const [loading, setLoading] = useState(true);
    const [errorOccurred, setErrorOccurred] = useState(false);
    const [canGoBack, setCanGoBack] = useState(false);
    const [sidebarVisible, setSidebarVisible] = useState(false);

    const [resolvedUri, setResolvedUri] = useState<string | null>(null);
    const [ticketNonce, setTicketNonce] = useState(0);

    useImperativeHandle(
      ref,
      () => ({
        reload: () => {
          setErrorOccurred(false);
          setTicketNonce((n) => n + 1);
          webViewRef.current?.reload();
        },
        injectJavaScript: (script: string) => {
          webViewRef.current?.injectJavaScript(script);
        },
      }),
      []
    );

    // Mint a short-lived single-use SSO ticket (45s TTL) via POST so the permanent API token
    // is NEVER placed in query strings, server access logs, or WebView navigation history.
    useEffect(() => {
      let cancelled = false;
      const crmBase = getCrmBaseUrl();
      if (!token) {
        setResolvedUri(`${crmBase}${path}`);
        return;
      }
      (async () => {
        try {
          const resp = await apiRequest<{ ticket: string }>('/auth/webview-ticket/', {
            method: 'POST',
            token,
            suppressErrorLog: true,
          });
          if (!cancelled && resp?.ticket) {
            setResolvedUri(
              `${crmBase}/api/v1/auth/webview-bridge/?ticket=${encodeURIComponent(resp.ticket)}&next=${encodeURIComponent(path)}`
            );
            return;
          }
        } catch {
          // Graceful fallback only for older server builds without /auth/webview-ticket/
        }
        if (!cancelled) {
          setResolvedUri(
            `${crmBase}/api/v1/auth/webview-bridge/?token=${encodeURIComponent(token)}&next=${encodeURIComponent(path)}`
          );
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [token, path, ticketNonce]);

    const initialUri = resolvedUri || `${getCrmBaseUrl()}${path}`;

    const targetBasePath = useMemo(() => {
      return path.split('?')[0];
    }, [path]);

    // CSS injected into the page to adapt desktop pages into a responsive mobile app experience
    const injectedCss = useMemo(() => {
      const isDark = mode === 'dark';
      const bgColor = isDark ? '#0c0e14' : '#F4F7FC';
      const textColor = isDark ? '#edf0f7' : '#0A1128';
      const cardBg = isDark ? '#141722' : '#ffffff';
      const border = isDark ? '#262b3b' : '#e2e8f0';

      return `
        /* --- 1. Global Reset & Mobile Shell --- */
        html, body, body:has(.shell) {
          margin: 0 !important;
          padding: 0 !important;
          overflow-x: hidden !important;
          overflow-y: auto !important;
          width: 100% !important;
          max-width: 100vw !important;
          height: auto !important;
          min-height: 100% !important;
          background-color: ${bgColor} !important;
          color: ${textColor} !important;
          -webkit-overflow-scrolling: touch !important;
          -webkit-text-size-adjust: 100% !important;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif !important;
        }
        .shell {
          margin: 0 !important;
          padding: 0 !important;
          height: auto !important;
          min-height: 100% !important;
          overflow: visible !important;
          display: block !important;
          background-color: ${bgColor} !important;
        }
        main, #main, .analytics-dashboard-wrap, .performance-page, .leaves-page {
          overflow: visible !important;
          height: auto !important;
          min-height: auto !important;
          flex: none !important;
          /* 140px bottom padding ensures floating tab bar never covers content or buttons */
          padding: 10px 12px 140px !important;
          max-width: 100vw !important;
          box-sizing: border-box !important;
        }

        /* --- 2. Hide Desktop Chrome & Duplicate Header Headings --- */
        .sidebar, #sidebar, .topbar, footer, .footer, .skip, .menu-toggle, .breadcrumbs, .date-label {
          display: none !important;
        }
        /* Hide redundant web page titles; the native mobile header already displays title & subtitle */
        .an-header-title,
        .performance-hero .eyebrow,
        .performance-hero h1,
        .performance-hero p,
        .leaves-header .eyebrow,
        .leaves-header h1,
        .leaves-header p,
        .page-heading > div:first-child h1,
        .page-heading > div:first-child p {
          display: none !important;
        }
        .an-header {
          margin-bottom: 12px !important;
          padding: 0 !important;
          justify-content: flex-end !important;
        }
        .performance-hero, .leaves-header, .page-heading {
          margin-bottom: 12px !important;
          padding: 0 !important;
        }

        /* --- 3. Responsive KPI Grids (2 columns on mobile, not 1 giant stacked column!) --- */
        .an-kpis-grid {
          display: grid !important;
          grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
          gap: 8px !important;
          margin-bottom: 16px !important;
        }
        .an-kpi-card {
          padding: 10px 12px !important;
          border-radius: 12px !important;
          border: 1px solid ${border} !important;
          background-color: ${cardBg} !important;
          min-height: 80px !important;
          display: flex !important;
          flex-direction: column !important;
          justify-content: space-between !important;
        }
        .an-kpi-val {
          font-size: 1.35rem !important;
          font-weight: 750 !important;
          letter-spacing: -0.5px !important;
        }
        .an-kpi-title {
          font-size: 11px !important;
          line-height: 1.3 !important;
        }

        /* Performance 5-KPI Grid */
        .performance-metrics-grid {
          display: grid !important;
          grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
          gap: 8px !important;
          margin-bottom: 16px !important;
        }
        .performance-metric-card {
          padding: 10px 12px !important;
          border-radius: 12px !important;
          border: 1px solid ${border} !important;
          background-color: ${cardBg} !important;
        }
        .performance-metric-card:last-child {
          grid-column: span 2 !important;
        }
        .performance-metric-val {
          font-size: 1.35rem !important;
          font-weight: 750 !important;
        }

        /* Leaves KPI Grid */
        .leaves-metrics-grid {
          display: grid !important;
          grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
          gap: 8px !important;
          margin-bottom: 16px !important;
        }
        .leaves-metric-card {
          padding: 10px 12px !important;
          border-radius: 12px !important;
        }

        /* Live Telemetry Strip */
        .an-telemetry-strip {
          display: grid !important;
          grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
          gap: 6px !important;
          margin-bottom: 14px !important;
        }
        .an-telemetry-chip {
          padding: 8px 10px !important;
          font-size: 11px !important;
          border-radius: 10px !important;
        }

        /* Performance Horizon Grid */
        .performance-horizon-grid {
          display: grid !important;
          grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
          gap: 8px !important;
          margin-bottom: 14px !important;
        }
        .performance-horizon-card {
          padding: 10px 12px !important;
          border-radius: 10px !important;
        }

        /* --- 4. Responsive Filter Cards & Dropdowns (Collapsible on Mobile) --- */
        .an-filter-bar, .performance-filter-card, .leaves-filter-card {
          padding: 10px 12px !important;
          border-radius: 12px !important;
          margin-bottom: 14px !important;
          border: 1px solid ${border} !important;
          background-color: ${cardBg} !important;
        }
        .an-pills-row {
          display: flex !important;
          flex-wrap: wrap !important;
          gap: 6px !important;
          align-items: center !important;
        }
        .an-pill-btn {
          padding: 4px 10px !important;
          font-size: 11px !important;
        }

        /* Overview: Hide dropdowns by default on mobile so KPIs appear first */
        .an-dropdowns-row {
          display: none !important;
          flex-direction: column !important;
          gap: 8px !important;
          padding-top: 10px !important;
        }
        .an-dropdowns-row.mobile-open {
          display: flex !important;
        }

        /* Performance: Hide filter fields by default on mobile */
        .performance-filter-form {
          display: none !important;
          flex-direction: column !important;
          gap: 8px !important;
        }
        .performance-filter-form.mobile-open {
          display: flex !important;
        }

        /* Leaves: Hide filter fields by default on mobile */
        .leaves-filter-form {
          display: none !important;
          flex-direction: column !important;
          gap: 8px !important;
        }
        .leaves-filter-form.mobile-open {
          display: flex !important;
        }

        .an-filter-group, .performance-filter-field, .leaves-filter-field {
          display: flex !important;
          flex-direction: column !important;
          align-items: stretch !important;
          gap: 4px !important;
          width: 100% !important;
        }
        .an-filter-actions, .performance-filter-actions, .leaves-filter-actions {
          display: flex !important;
          width: 100% !important;
          justify-content: flex-end !important;
          gap: 8px !important;
          margin-top: 8px !important;
        }

        /* Full width mobile inputs & select dropdowns */
        .an-select, .an-date-input, select, input[type="text"], input[type="date"], textarea {
          width: 100% !important;
          max-width: 100% !important;
          box-sizing: border-box !important;
          font-size: 13px !important;
          min-height: 40px !important;
          border-radius: 8px !important;
        }
        button, .button, .an-btn, .performance-apply-btn, .leaves-apply-btn {
          min-height: 38px !important;
          font-size: 12px !important;
          padding: 6px 14px !important;
          border-radius: 8px !important;
          box-sizing: border-box !important;
        }

        /* --- 5. Chart Containers --- */
        .an-donuts-grid {
          display: grid !important;
          grid-template-columns: 1fr !important;
          gap: 12px !important;
          margin-bottom: 16px !important;
        }
        .an-chart-card {
          padding: 12px !important;
          border-radius: 12px !important;
        }
        .an-chart-container {
          position: relative !important;
          max-width: 100% !important;
        }

        /* --- 6. Responsive Tables with Smooth Horizontal Scroll --- */
        .table-responsive, [class*="table-wrap"], [class*="table-container"], .panel.spaced {
          max-width: 100% !important;
          overflow-x: auto !important;
          -webkit-overflow-scrolling: touch !important;
          border-radius: 12px !important;
          margin-bottom: 14px !important;
        }
        table {
          min-width: 480px !important;
          width: 100% !important;
        }
        th, td {
          padding: 8px 10px !important;
          font-size: 12px !important;
          white-space: nowrap !important;
        }

        /* --- 7. Notice Compose Panel & Notice Stream Cards --- */
        #new-notice-dialog, .notice-compose-panel {
          padding: 14px !important;
          border-radius: 12px !important;
          margin-bottom: 16px !important;
        }
        .notice-card {
          max-width: 100% !important;
          width: 100% !important;
          box-sizing: border-box !important;
          overflow: hidden !important;
        }
        .notice-card .panel-heading {
          display: flex !important;
          flex-direction: column !important;
          align-items: stretch !important;
          padding: 14px 16px 10px !important;
          gap: 10px !important;
          width: 100% !important;
          box-sizing: border-box !important;
        }
        .notice-title-group {
          width: 100% !important;
          min-width: 0 !important;
          max-width: 100% !important;
        }
        .notice-title-group h2 {
          display: block !important;
          font-size: 16px !important;
          line-height: 1.4 !important;
          font-weight: 700 !important;
          white-space: normal !important;
          overflow-wrap: anywhere !important;
          word-break: break-word !important;
          margin: 0 0 4px 0 !important;
        }
        .notice-actions {
          width: 100% !important;
          max-width: 100% !important;
          display: flex !important;
          flex-wrap: wrap !important;
          justify-content: space-between !important;
          align-items: center !important;
          gap: 8px !important;
        }
        .notice-audience-badge {
          max-width: calc(100% - 38px) !important;
          white-space: normal !important;
          overflow-wrap: anywhere !important;
          word-break: break-word !important;
          line-height: 1.35 !important;
        }
        .notice-body {
          padding: 0 16px 16px !important;
          white-space: pre-line !important;
          overflow-wrap: anywhere !important;
        }
        .notice-attachments {
          padding: 12px 16px 14px !important;
        }
        .form-grid {
          display: flex !important;
          flex-direction: column !important;
          gap: 10px !important;
        }
        .form-grid .span-two {
          width: 100% !important;
        }
        .recipient-type-selector {
          display: flex !important;
          flex-direction: column !important;
          gap: 8px !important;
        }

        /* --- 8. Approvals & Correction Action Buttons --- */
        .leaves-action-buttons, .attendance-table td form {
          display: flex !important;
          gap: 6px !important;
          align-items: center !important;
        }
        .btn-correction-approve, .leaves-action-buttons .button.primary {
          background-color: #10B981 !important;
          color: #ffffff !important;
          border: none !important;
          border-radius: 8px !important;
          padding: 6px 12px !important;
          font-weight: 600 !important;
          font-size: 12px !important;
        }
        .btn-correction-reject, .leaves-action-buttons .button:not(.primary) {
          background-color: #EF4444 !important;
          color: #ffffff !important;
          border: none !important;
          border-radius: 8px !important;
          padding: 6px 12px !important;
          font-weight: 600 !important;
          font-size: 12px !important;
        }
        .attendance-filter-card, .attendance-table-card {
          padding: 12px !important;
          border-radius: 12px !important;
          margin-bottom: 12px !important;
        }
        .status-pill.badge-warning {
          background: rgba(245, 158, 11, 0.15) !important;
          color: #D97706 !important;
          border-radius: 6px !important;
          padding: 3px 8px !important;
          font-weight: 600 !important;
        }
        .status-pill.badge-success {
          background: rgba(16, 185, 129, 0.15) !important;
          color: #059669 !important;
          border-radius: 6px !important;
          padding: 3px 8px !important;
          font-weight: 600 !important;
        }
        .status-pill.badge-danger {
          background: rgba(239, 68, 68, 0.15) !important;
          color: #DC2626 !important;
          border-radius: 6px !important;
          padding: 3px 8px !important;
          font-weight: 600 !important;
        }
      `;
    }, [mode]);

    const combinedInjectedJs = useMemo(() => {
      return `
        (function() {
          try {
            var style = document.createElement('style');
            style.type = 'text/css';
            style.appendChild(document.createTextNode(\`${injectedCss}\`));
            document.head.appendChild(style);

            var meta = document.querySelector('meta[name="viewport"]');
            if (!meta) {
              meta = document.createElement('meta');
              meta.name = 'viewport';
              document.head.appendChild(meta);
            }
            meta.content = 'width=device-width, initial-scale=1.0, maximum-scale=3.0, user-scalable=yes';

            // 1. Collapsible filter toggle for Overview page
            var dropdowns = document.querySelector('.an-dropdowns-row');
            var pillsRow = document.querySelector('.an-pills-row');
            if (dropdowns && pillsRow && !document.getElementById('mobile-overview-filter-toggle')) {
              var toggleBtn = document.createElement('button');
              toggleBtn.id = 'mobile-overview-filter-toggle';
              toggleBtn.type = 'button';
              toggleBtn.innerHTML = 'Filters ▾';
              toggleBtn.style.cssText = 'background: rgba(91,92,226,0.12); color: #5b5ce2; border: 1px solid rgba(91,92,226,0.3); border-radius: 16px; padding: 4px 10px; font-size: 11px; font-weight: 600; cursor: pointer; margin-left: auto;';
              toggleBtn.onclick = function() {
                var isOpen = dropdowns.classList.toggle('mobile-open');
                toggleBtn.innerHTML = isOpen ? 'Filters ▴' : 'Filters ▾';
              };
              pillsRow.appendChild(toggleBtn);
            }

            // 2. Collapsible filter toggle for Performance Command page
            var perfForm = document.querySelector('.performance-filter-form');
            var perfCard = document.querySelector('.performance-filter-card');
            if (perfForm && perfCard && !document.getElementById('mobile-perf-filter-toggle')) {
              var perfToggle = document.createElement('button');
              perfToggle.id = 'mobile-perf-filter-toggle';
              perfToggle.type = 'button';
              perfToggle.innerHTML = 'Date & Filter Options ▾';
              perfToggle.style.cssText = 'width: 100%; background: rgba(91,92,226,0.08); color: #5b5ce2; border: 1px solid rgba(91,92,226,0.25); border-radius: 8px; padding: 8px 12px; font-size: 12px; font-weight: 600; cursor: pointer; margin-bottom: 8px; text-align: left; display: flex; justify-content: space-between; align-items: center;';
              perfToggle.onclick = function() {
                var isOpen = perfForm.classList.toggle('mobile-open');
                perfToggle.innerHTML = isOpen ? 'Date & Filter Options ▴' : 'Date & Filter Options ▾';
              };
              perfCard.insertBefore(perfToggle, perfForm);
            }

            // 3. Collapsible filter toggle for Leaves page
            var leavesForm = document.querySelector('.leaves-filter-form');
            var leavesCard = document.querySelector('.leaves-filter-card');
            if (leavesForm && leavesCard && !document.getElementById('mobile-leaves-filter-toggle')) {
              var leavesToggle = document.createElement('button');
              leavesToggle.id = 'mobile-leaves-filter-toggle';
              leavesToggle.type = 'button';
              leavesToggle.innerHTML = 'Search & Filters ▾';
              leavesToggle.style.cssText = 'width: 100%; background: rgba(91,92,226,0.08); color: #5b5ce2; border: 1px solid rgba(91,92,226,0.25); border-radius: 8px; padding: 8px 12px; font-size: 12px; font-weight: 600; cursor: pointer; margin-bottom: 8px; text-align: left; display: flex; justify-content: space-between; align-items: center;';
              leavesToggle.onclick = function() {
                var isOpen = leavesForm.classList.toggle('mobile-open');
                leavesToggle.innerHTML = isOpen ? 'Search & Filters ▴' : 'Search & Filters ▾';
              };
              leavesCard.insertBefore(leavesToggle, leavesForm);
            }
          } catch (e) {
            console.error('Injected script error', e);
          }
        })();
        ${injectedJavaScript || ''}
        true;
      `;
    }, [injectedCss, injectedJavaScript]);

    const handleNavChange = useCallback(
      (navState: WebViewNavigation) => {
        const url = navState.url || '';
        const isBridge = url.includes('/webview-bridge/');
        const isLogin = url.includes('/login/');

        // Determine if current URL is the root page for this tab
        const isAtTabRoot =
          url.endsWith(targetBasePath) ||
          url.endsWith(targetBasePath + '/') ||
          (url.includes(targetBasePath) &&
            !url.includes('/edit') &&
            !url.includes('/detail') &&
            !url.includes('/new') &&
            !url.includes('/apply'));

        // ONLY show back button if user navigated away from tab root into a subpage
        // Never show back button on tab root, login, or SSO bridge
        const allowBack = navState.canGoBack && !isBridge && !isLogin && !isAtTabRoot;
        setCanGoBack(allowBack);

        if (onNavigationStateChange) {
          onNavigationStateChange(navState);
        }
      },
      [targetBasePath, onNavigationStateChange]
    );

    const handleRefresh = useCallback(() => {
      setErrorOccurred(false);
      webViewRef.current?.reload();
    }, []);

    const handleBack = useCallback(() => {
      if (webViewRef.current) {
        // Safely navigate back within web view history, never stepping into bridge or API URLs
        const script = `
          (function() {
            if (window.history.length > 1 && document.referrer && !document.referrer.includes('/webview-bridge/')) {
              window.history.back();
            } else {
              window.location.href = '${getCrmBaseUrl()}${path}';
            }
          })();
          true;
        `;
        webViewRef.current.injectJavaScript(script);
      }
    }, [path]);

    // Handle Android hardware back button
    useEffect(() => {
      if (Platform.OS !== 'android') return;
      const onHardwareBack = () => {
        if (canGoBack && webViewRef.current) {
          handleBack();
          return true; // Handled within WebView
        }
        return false; // Allow standard Android back navigation
      };
      const sub = BackHandler.addEventListener('hardwareBackPress', onHardwareBack);
      return () => sub.remove();
    }, [canGoBack, handleBack]);

    const handleShouldStartLoadWithRequest = useCallback(
      (request: { url: string; isTopFrame?: boolean }) => {
        const url = request.url;
        // Allow initial SSO bridge requests
        if (url.includes('/webview-bridge/')) {
          return true;
        }
        // Strictly prevent top-level document navigation to /api/ endpoints (which return JSON)
        if (url.includes('/api/v1/') || url.includes('/api/')) {
          return false;
        }
        return true;
      },
      []
    );

    if (!token) {
      return (
        <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={safeAreaEdges}>
          <View style={styles.errorBox}>
            <Text style={[styles.errorTitle, { color: colors.text }]}>Authentication Required</Text>
            <Text style={[styles.errorText, { color: colors.muted }]}>
              Please sign in again to access the admin portal.
            </Text>
          </View>
        </SafeAreaView>
      );
    }

    return (
      <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={safeAreaEdges}>
        {/* Admin Screen Header */}
        <View style={[styles.header, { backgroundColor: colors.surface, borderBottomColor: colors.border }]}>
          <View style={styles.headerLeft}>
            {canGoBack || showBackButton ? (
              <Pressable
                onPress={canGoBack ? handleBack : onBackPress}
                style={({ pressed }) => [styles.navButton, { opacity: pressed ? 0.6 : 1 }]}
                accessibilityLabel="Go back"
                hitSlop={8}
              >
                <VectorIcon name="chevron-left" size={20} color={colors.primary} />
              </Pressable>
            ) : null}
            <Pressable
              onPress={() => setSidebarVisible(true)}
              style={({ pressed }) => [styles.menuButton, { opacity: pressed ? 0.6 : 1 }]}
              accessibilityLabel="Open navigation menu"
              hitSlop={8}
            >
              <VectorIcon name="menu" size={20} color={colors.primary} />
            </Pressable>
            <View style={styles.titleWrap}>
              <Text style={[styles.title, { color: colors.text }]} numberOfLines={1}>
                {title}
              </Text>
              {subtitle ? (
                <Text style={[styles.subtitle, { color: colors.muted }]} numberOfLines={1}>
                  {subtitle}
                </Text>
              ) : null}
            </View>
          </View>

          <View style={styles.headerRight}>
            {rightAction}
            <Pressable
              onPress={handleRefresh}
              style={({ pressed }) => [
                styles.iconButton,
                { backgroundColor: colors.surfaceMuted, opacity: pressed ? 0.6 : 1 },
              ]}
              accessibilityLabel="Refresh content"
              hitSlop={8}
            >
              <VectorIcon name="refresh" size={18} color={colors.primary} />
            </Pressable>
          </View>
        </View>

        {/* Embedded WebView */}
        <View style={styles.webviewWrapper}>
          {errorOccurred ? (
            <View style={styles.errorBox}>
              <Text style={[styles.errorTitle, { color: colors.text }]}>Failed to load content</Text>
              <Text style={[styles.errorText, { color: colors.muted }]}>
                Check your internet connection and try again.
              </Text>
              <Pressable
                onPress={handleRefresh}
                style={[styles.retryButton, { backgroundColor: colors.primary }]}
              >
                <Text style={styles.retryButtonText}>Retry</Text>
              </Pressable>
            </View>
          ) : (
            <WebView
              ref={webViewRef}
              source={{ uri: initialUri }}
              injectedJavaScript={combinedInjectedJs}
              onNavigationStateChange={handleNavChange}
              onShouldStartLoadWithRequest={handleShouldStartLoadWithRequest}
              onLoadStart={() => {
                setLoading(true);
                setErrorOccurred(false);
              }}
              onLoadEnd={() => setLoading(false)}
              onError={() => {
                setLoading(false);
                setErrorOccurred(true);
              }}
              onHttpError={(syntheticEvent) => {
                const { nativeEvent } = syntheticEvent;
                if (nativeEvent.statusCode >= 400) {
                  setLoading(false);
                }
              }}
              javaScriptEnabled={true}
              domStorageEnabled={true}
              sharedCookiesEnabled={true}
              setSupportMultipleWindows={false}
              pullToRefreshEnabled={Platform.OS === 'android'}
              allowsBackForwardNavigationGestures={true}
              startInLoadingState={true}
              renderLoading={() => (
                <View style={[styles.loaderContainer, { backgroundColor: colors.background }]}>
                  <ActivityIndicator size="large" color={colors.primary} />
                  <Text style={[styles.loaderText, { color: colors.muted }]}>Loading {title}...</Text>
                </View>
              )}
              style={[styles.webview, { backgroundColor: colors.background }]}
            />
          )}
        </View>

        {/* Global Admin Sidebar Drawer Modal */}
        <AdminSidebarModal
          visible={sidebarVisible}
          onClose={() => setSidebarVisible(false)}
        />
      </SafeAreaView>
    );
  }
);

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  title: {
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  subtitle: {
    fontSize: 12,
    marginTop: 1,
  },
  menuButton: {
    padding: 6,
    marginRight: 4,
    borderRadius: 8,
  },
  titleWrap: {
    flex: 1,
  },
  navButton: {
    padding: 6,
    marginRight: 2,
    borderRadius: 8,
  },
  iconButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  webviewWrapper: {
    flex: 1,
    position: 'relative',
  },
  webview: {
    flex: 1,
  },
  loaderContainer: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  loaderText: {
    fontSize: 14,
    fontWeight: '500',
  },
  errorBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    gap: 10,
  },
  errorTitle: {
    fontSize: 17,
    fontWeight: '700',
  },
  errorText: {
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
  },
  retryButton: {
    marginTop: 8,
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 8,
  },
  retryButtonText: {
    color: '#FFFFFF',
    fontWeight: '600',
    fontSize: 14,
  },
});
