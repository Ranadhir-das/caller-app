import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { AnimatedBackButton } from '@/components/AnimatedBackButton';
import { KeyboardAwareContainer } from '@/components/KeyboardAwareContainer';
import { useAuth } from '@/context/AuthContext';
import { useAppStyles, useAppTheme, type AppColors } from '@/context/AppThemeContext';
import {
  cleanupFeeStructureCache,
  computeResponsiveMediaHeight,
  ensureFeeStructureLocalFile,
  fetchFeeStructureCatalog,
  filterInstitutesByQuery,
  formatFileSize,
  isPdfFeeItem,
  openFeeStructureFile,
  renderCachedPdfPages,
  searchFeeCatalog,
  shareFeeStructureFile,
  type FeeCountryGroup,
  type FeeInstituteGroup,
  type FeeStructureItem,
  type RenderedPdfPage,
} from '@/services/feeStructures';

function formatUpdatedDate(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
}

type PreviewState = {
  feeId: number | null;
  status: 'idle' | 'loading' | 'ready' | 'error';
  localUri: string | null;
  naturalWidth: number;
  naturalHeight: number;
  pdfPages: RenderedPdfPage[];
  pdfTotalPages: number;
  errorMessage: string | null;
};

const INITIAL_PREVIEW: PreviewState = {
  feeId: null,
  status: 'idle',
  localUri: null,
  naturalWidth: 0,
  naturalHeight: 0,
  pdfPages: [],
  pdfTotalPages: 0,
  errorMessage: null,
};

export default function FeeStructuresScreen() {
  const { token } = useAuth();
  const { colors } = useAppTheme();
  const styles = useAppStyles(createStyles);
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();

  const isCompact = windowWidth < 360;
  const horizontalPad = isCompact ? 12 : 16;
  const countryColumns = windowWidth >= 700 ? 3 : windowWidth >= 340 ? 2 : 1;
  const countryGridGap = 10;
  const countryCardWidth = Math.floor(
    (windowWidth - horizontalPad * 2 - countryGridGap * (countryColumns - 1)) / countryColumns,
  );
  // Inner width available inside the viewer card for full-bleed responsive image & PDF pages
  const previewContentWidth = Math.max(220, windowWidth - horizontalPad * 2 - (isCompact ? 24 : 32));

  const [countries, setCountries] = useState<FeeCountryGroup[]>([]);
  const [totals, setTotals] = useState({ countries: 0, institutes: 0, fees: 0 });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [globalQuery, setGlobalQuery] = useState('');
  const [instituteFilter, setInstituteFilter] = useState('');

  const [selectedCountryId, setSelectedCountryId] = useState<number | null>(null);
  const [selectedInstituteId, setSelectedInstituteId] = useState<number | null>(null);
  const [selectedFeeId, setSelectedFeeId] = useState<number | null>(null);

  const [preview, setPreview] = useState<PreviewState>(INITIAL_PREVIEW);
  const [previewReloadKey, setPreviewReloadKey] = useState(0);
  const [sharingFeeId, setSharingFeeId] = useState<number | null>(null);
  const [openingFeeId, setOpeningFeeId] = useState<number | null>(null);
  const [lightboxState, setLightboxState] = useState<{ visible: boolean; pageIndex: number }>({
    visible: false,
    pageIndex: 0,
  });

  const actionControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    actionControllerRef.current = controller;
    void cleanupFeeStructureCache();
    return () => controller.abort();
  }, [token]);

  const loadCatalog = useCallback(async () => {
    if (!token) return;
    setError(null);
    try {
      const data = await fetchFeeStructureCatalog(token);
      setCountries(data.countries || []);
      setTotals({
        countries: data.total_countries || 0,
        institutes: data.total_institutes || 0,
        fees: data.total_fee_structures || 0,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load institute fee structures.');
    }
  }, [token]);

  useEffect(() => {
    setLoading(true);
    loadCatalog().finally(() => setLoading(false));
  }, [loadCatalog]);

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    loadCatalog().finally(() => {
      setRefreshing(false);
      setPreviewReloadKey((k) => k + 1);
    });
  }, [loadCatalog]);

  const selectedCountry: FeeCountryGroup | null = useMemo(() => {
    if (selectedCountryId == null) return null;
    return countries.find((c) => c.id === selectedCountryId) ?? null;
  }, [countries, selectedCountryId]);

  const selectedInstitute: FeeInstituteGroup | null = useMemo(() => {
    if (!selectedCountry || selectedInstituteId == null) return null;
    return selectedCountry.institutes.find((inst) => inst.id === selectedInstituteId) ?? null;
  }, [selectedCountry, selectedInstituteId]);

  const selectedFee: FeeStructureItem | null = useMemo(() => {
    if (!selectedInstitute) return null;
    if (selectedFeeId != null) {
      const exact = selectedInstitute.courses.find((c) => c.id === selectedFeeId);
      if (exact) return exact;
    }
    return selectedInstitute.courses[0] ?? null;
  }, [selectedInstitute, selectedFeeId]);

  // Download selected fee structure to authenticated local cache and prepare inline preview
  // (measures natural image aspect ratio for JPEGs/PNGs, or renders crisp PDF pages natively).
  useEffect(() => {
    if (!selectedFee || !token) {
      setPreview(INITIAL_PREVIEW);
      return;
    }

    const controller = new AbortController();
    let active = true;

    setPreview({
      feeId: selectedFee.id,
      status: 'loading',
      localUri: null,
      naturalWidth: 0,
      naturalHeight: 0,
      pdfPages: [],
      pdfTotalPages: 0,
      errorMessage: null,
    });

    (async () => {
      try {
        const localUri = await ensureFeeStructureLocalFile(selectedFee, token, controller.signal);
        if (!active || controller.signal.aborted) return;

        if (isPdfFeeItem(selectedFee)) {
          let pdfPages: RenderedPdfPage[] = [];
          let pdfTotalPages = 0;
          try {
            const targetPx = Math.min(1400, Math.max(900, Math.round(previewContentWidth * 2.5)));
            const rendered = await renderCachedPdfPages(localUri, targetPx, 15);
            if (rendered && rendered.pages.length > 0) {
              pdfPages = rendered.pages;
              pdfTotalPages = rendered.pageCount;
            }
          } catch {
            // Fall back cleanly to external PDF open button if PDF is encrypted/unsupported.
          }
          if (!active || controller.signal.aborted) return;
          setPreview({
            feeId: selectedFee.id,
            status: 'ready',
            localUri,
            naturalWidth: 0,
            naturalHeight: 0,
            pdfPages,
            pdfTotalPages,
            errorMessage: null,
          });
        } else {
          const dims = await new Promise<{ width: number; height: number }>((resolve) => {
            Image.getSize(
              localUri,
              (w, h) => resolve({ width: w, height: h }),
              () => resolve({ width: 0, height: 0 }),
            );
          });
          if (!active || controller.signal.aborted) return;
          setPreview({
            feeId: selectedFee.id,
            status: 'ready',
            localUri,
            naturalWidth: dims.width,
            naturalHeight: dims.height,
            pdfPages: [],
            pdfTotalPages: 0,
            errorMessage: null,
          });
        }
      } catch (err) {
        if (!active || controller.signal.aborted) return;
        setPreview({
          feeId: selectedFee.id,
          status: 'error',
          localUri: null,
          naturalWidth: 0,
          naturalHeight: 0,
          pdfPages: [],
          pdfTotalPages: 0,
          errorMessage:
            err instanceof Error
              ? err.message
              : 'Unable to load preview. Tap Retry or open in your device viewer.',
        });
      }
    })();

    return () => {
      active = false;
      controller.abort();
    };
  }, [selectedFee?.id, selectedFee?.updated_at, selectedFee?.file_size, token, previewReloadKey]);

  const searchHits = useMemo(
    () => searchFeeCatalog(countries, globalQuery),
    [countries, globalQuery],
  );

  const visibleInstitutes = useMemo(
    () => (selectedCountry ? filterInstitutesByQuery(selectedCountry.institutes, instituteFilter) : []),
    [selectedCountry, instituteFilter],
  );

  const currentStep: 1 | 2 | 3 = selectedInstitute ? 3 : selectedCountry ? 2 : 1;

  const handleSelectCountry = (country: FeeCountryGroup) => {
    setSelectedCountryId(country.id);
    setSelectedInstituteId(null);
    setSelectedFeeId(null);
    setInstituteFilter('');
  };

  const handleSelectInstitute = (inst: FeeInstituteGroup) => {
    setSelectedInstituteId(inst.id);
    setSelectedFeeId(inst.courses[0]?.id ?? null);
  };

  const handleJumpToSearchHit = (
    country: FeeCountryGroup,
    institute: FeeInstituteGroup,
    fee: FeeStructureItem,
  ) => {
    setGlobalQuery('');
    setInstituteFilter('');
    setSelectedCountryId(country.id);
    setSelectedInstituteId(institute.id);
    setSelectedFeeId(fee.id);
  };

  const handleBackNavigation = () => {
    if (selectedInstitute) {
      setSelectedInstituteId(null);
      setSelectedFeeId(null);
      return;
    }
    if (selectedCountry) {
      setSelectedCountryId(null);
      setInstituteFilter('');
      return;
    }
    router.back();
  };

  const handleShareFeeSheet = async (item: FeeStructureItem) => {
    if (!token) {
      Alert.alert('Sign in required', 'Please sign in again to share this fee structure.');
      return;
    }
    if (sharingFeeId === item.id) return;
    setSharingFeeId(item.id);
    try {
      const cachedUri = preview.feeId === item.id ? preview.localUri : null;
      await shareFeeStructureFile(item, token, cachedUri, actionControllerRef.current?.signal);
    } catch (err) {
      if (!actionControllerRef.current?.signal.aborted) {
        Alert.alert(
          'Unable to share',
          err instanceof Error ? err.message : 'Could not share this fee structure file.',
        );
      }
    } finally {
      setSharingFeeId((prev) => (prev === item.id ? null : prev));
    }
  };

  const handleOpenExternalFile = async (item: FeeStructureItem) => {
    if (!token) {
      Alert.alert('Sign in required', 'Please sign in again to open this fee structure.');
      return;
    }
    if (openingFeeId === item.id) return;
    setOpeningFeeId(item.id);
    try {
      const cachedUri = preview.feeId === item.id ? preview.localUri : null;
      await openFeeStructureFile(item, token, cachedUri, actionControllerRef.current?.signal);
    } catch (err) {
      if (!actionControllerRef.current?.signal.aborted) {
        Alert.alert(
          'Unable to open file',
          err instanceof Error ? err.message : 'Could not open this fee structure document.',
        );
      }
    } finally {
      setOpeningFeeId((prev) => (prev === item.id ? null : prev));
    }
  };

  // Build unified lightbox slides (single high-res image OR all rendered PDF pages)
  const lightboxSlides = useMemo(() => {
    if (!selectedFee || preview.feeId !== selectedFee.id || preview.status !== 'ready') return [];
    if (isPdfFeeItem(selectedFee)) {
      return preview.pdfPages.map((p) => ({
        uri: p.uri,
        label: `Page ${p.pageNumber} of ${preview.pdfTotalPages || preview.pdfPages.length}`,
      }));
    }
    if (preview.localUri) {
      return [{ uri: preview.localUri, label: selectedFee.original_filename }];
    }
    return [];
  }, [selectedFee, preview]);

  const openLightbox = (pageIndex = 0) => {
    if (lightboxSlides.length === 0) {
      if (selectedFee) void handleOpenExternalFile(selectedFee);
      return;
    }
    setLightboxState({
      visible: true,
      pageIndex: Math.max(0, Math.min(pageIndex, lightboxSlides.length - 1)),
    });
  };

  const activeLightboxSlide = lightboxSlides[lightboxState.pageIndex] ?? lightboxSlides[0] ?? null;
  const fullImageDisplayHeight = computeResponsiveMediaHeight(
    preview.naturalWidth,
    preview.naturalHeight,
    previewContentWidth,
    220,
    1400,
  );

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      {/* Responsive Top Header */}
      <View style={[styles.header, { paddingHorizontal: horizontalPad }]}>
        <AnimatedBackButton onPress={handleBackNavigation} />
        <View style={styles.headerTextCol}>
          <Text
            style={[styles.headerTitle, isCompact && { fontSize: 16.5 }]}
            numberOfLines={1}
          >
            Institute Fee Structures
          </Text>
          <Text style={styles.headerSub} numberOfLines={1}>
            {totals.countries} {totals.countries === 1 ? 'country' : 'countries'} ·{' '}
            {totals.institutes} {totals.institutes === 1 ? 'institute' : 'institutes'} ·{' '}
            {totals.fees} {totals.fees === 1 ? 'sheet' : 'sheets'}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Refresh fee structures"
          onPress={onRefresh}
          style={({ pressed }) => [styles.refreshBtn, pressed && styles.pressed]}
        >
          <Text style={styles.refreshBtnText}>↻</Text>
        </Pressable>
      </View>

      <KeyboardAwareContainer
        contentContainerStyle={[
          styles.scrollContent,
          { paddingHorizontal: horizontalPad, paddingTop: 12 },
        ]}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={colors.primary}
          />
        }
      >
        {/* Clean Single-Line Search Bar (never clips placeholder) */}
        <View style={styles.searchBox}>
          <Text style={styles.searchIcon}>🔍</Text>
          <TextInput
            value={globalQuery}
            onChangeText={setGlobalQuery}
            placeholder="Search country, institute, or course..."
            placeholderTextColor={colors.placeholder}
            style={styles.searchInput}
            returnKeyType="search"
            autoCapitalize="none"
            autoCorrect={false}
            multiline={false}
            numberOfLines={1}
          />
          {globalQuery.length > 0 && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Clear search"
              onPress={() => setGlobalQuery('')}
              hitSlop={8}
              style={styles.clearBtn}
            >
              <Text style={styles.clearBtnText}>✕</Text>
            </Pressable>
          )}
        </View>

        {/* Responsive Horizontal Breadcrumb Trail (never crushes long names) */}
        {globalQuery.trim().length === 0 && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.stepperScroll}
            style={styles.stepperOuter}
          >
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setSelectedCountryId(null);
                setSelectedInstituteId(null);
                setSelectedFeeId(null);
                setInstituteFilter('');
              }}
              style={[styles.stepPill, currentStep === 1 && styles.stepPillActive]}
            >
              <Text style={[styles.stepNum, currentStep === 1 && styles.stepNumActive]}>1</Text>
              <Text style={[styles.stepLabel, currentStep === 1 && styles.stepLabelActive]}>
                {selectedCountry ? selectedCountry.name : 'Country'}
              </Text>
            </Pressable>

            <Text style={styles.stepArrow}>›</Text>

            <Pressable
              accessibilityRole="button"
              disabled={!selectedCountry}
              onPress={() => {
                if (!selectedCountry) return;
                setSelectedInstituteId(null);
                setSelectedFeeId(null);
              }}
              style={[
                styles.stepPill,
                currentStep === 2 && styles.stepPillActive,
                !selectedCountry && styles.stepPillDisabled,
              ]}
            >
              <Text style={[styles.stepNum, currentStep === 2 && styles.stepNumActive]}>2</Text>
              <Text
                style={[styles.stepLabel, currentStep === 2 && styles.stepLabelActive]}
                numberOfLines={1}
              >
                {selectedInstitute
                  ? selectedInstitute.name.length > 26
                    ? `${selectedInstitute.name.slice(0, 25)}…`
                    : selectedInstitute.name
                  : 'Institute'}
              </Text>
            </Pressable>

            <Text style={styles.stepArrow}>›</Text>

            <View
              style={[
                styles.stepPill,
                currentStep === 3 && styles.stepPillActive,
                !selectedInstitute && styles.stepPillDisabled,
              ]}
            >
              <Text style={[styles.stepNum, currentStep === 3 && styles.stepNumActive]}>3</Text>
              <Text style={[styles.stepLabel, currentStep === 3 && styles.stepLabelActive]}>
                {selectedFee ? selectedFee.course_name : 'Course'}
              </Text>
            </View>
          </ScrollView>
        )}

        {/* Loading / Error / Empty States */}
        {loading ? (
          <View style={styles.centerBox}>
            <ActivityIndicator size="large" color={colors.primary} />
            <Text style={styles.centerSubtitle}>Loading fee structures...</Text>
          </View>
        ) : error ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyIcon}>⚠️</Text>
            <Text style={styles.emptyTitle}>Could not load fee directory</Text>
            <Text style={styles.emptySub}>{error}</Text>
            <Pressable style={[styles.primaryBtn, styles.fullWidthBtn]} onPress={onRefresh}>
              <Text style={styles.primaryBtnText}>Try Again</Text>
            </Pressable>
          </View>
        ) : countries.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyIcon}>🏛️</Text>
            <Text style={styles.emptyTitle}>No fee structures uploaded yet</Text>
            <Text style={styles.emptySub}>
              Once Admin uploads institute fee sheets (JPEG or PDF) in Vaani CRM, they will appear
              here by Country → Institute → Course.
            </Text>
          </View>
        ) : globalQuery.trim().length > 0 ? (
          /* GLOBAL SEARCH RESULTS */
          <View style={styles.section}>
            <Text style={styles.sectionHeader}>
              MATCHING FEE SHEETS ({searchHits.length})
            </Text>
            {searchHits.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyIcon}>🔎</Text>
                <Text style={styles.emptyTitle}>
                  No matches for &ldquo;{globalQuery.trim()}&rdquo;
                </Text>
                <Text style={styles.emptySub}>
                  Try searching by country name, college name, city, or course (like MBBS or MBA).
                </Text>
              </View>
            ) : (
              searchHits.map(({ country, institute, fee }) => {
                const pdf = isPdfFeeItem(fee);
                return (
                  <Pressable
                    key={fee.id}
                    accessibilityRole="button"
                    onPress={() => handleJumpToSearchHit(country, institute, fee)}
                    style={({ pressed }) => [styles.listCard, pressed && styles.pressed]}
                  >
                    <View
                      style={[
                        styles.typeBadgeIcon,
                        pdf ? styles.pdfBadgeBg : styles.imgBadgeBg,
                      ]}
                    >
                      <Text
                        style={[
                          styles.typeBadgeText,
                          pdf ? styles.pdfBadgeTxt : styles.imgBadgeTxt,
                        ]}
                      >
                        {pdf ? 'PDF' : 'IMG'}
                      </Text>
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={styles.cardTitle} numberOfLines={2}>
                        {institute.name}
                      </Text>
                      <Text style={styles.cardSub} numberOfLines={2}>
                        {country.name}
                        {institute.city ? ` · ${institute.city}` : ''} · {fee.course_name}
                        {fee.academic_year ? ` (${fee.academic_year})` : ''}
                      </Text>
                    </View>
                    <Text style={styles.chevron}>›</Text>
                  </Pressable>
                );
              })
            )}
          </View>
        ) : currentStep === 1 ? (
          /* STEP 1: SELECT COUNTRY */
          <View style={styles.section}>
            <Text style={styles.sectionHeader}>STEP 1 · SELECT COUNTRY</Text>
            <View style={[styles.countryGrid, { gap: countryGridGap }]}>
              {countries.map((country) => (
                <Pressable
                  key={country.id}
                  accessibilityRole="button"
                  accessibilityLabel={`Select ${country.name}`}
                  onPress={() => handleSelectCountry(country)}
                  style={({ pressed }) => [
                    styles.countryCard,
                    { width: countryCardWidth },
                    pressed && styles.pressed,
                  ]}
                >
                  <View style={styles.countryCardTop}>
                    <View style={styles.countryCodeChip}>
                      <Text style={styles.countryCodeText}>
                        {country.code || country.name.slice(0, 2).toUpperCase()}
                      </Text>
                    </View>
                    <Text style={styles.chevron}>›</Text>
                  </View>
                  <Text style={styles.countryName} numberOfLines={2}>
                    {country.name}
                  </Text>
                  <Text style={styles.countryMeta} numberOfLines={2}>
                    {country.institute_count}{' '}
                    {country.institute_count === 1 ? 'institute' : 'institutes'} ·{' '}
                    {country.fee_count} {country.fee_count === 1 ? 'sheet' : 'sheets'}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>
        ) : currentStep === 2 && selectedCountry ? (
          /* STEP 2: SELECT INSTITUTE */
          <View style={styles.section}>
            <View style={styles.stepTitleRow}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.sectionHeader} numberOfLines={2}>
                  STEP 2 · {selectedCountry.name.toUpperCase()}
                </Text>
                <Text style={styles.instSubheading}>
                  Choose an institute to view fee sheets
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  setSelectedCountryId(null);
                  setInstituteFilter('');
                }}
                style={styles.changeLinkBtn}
              >
                <Text style={styles.changeLinkText}>Change Country</Text>
              </Pressable>
            </View>

            {selectedCountry.institutes.length >= 4 && (
              <View style={styles.inlineFilterBox}>
                <TextInput
                  value={instituteFilter}
                  onChangeText={setInstituteFilter}
                  placeholder={`Filter in ${selectedCountry.name}...`}
                  placeholderTextColor={colors.placeholder}
                  style={styles.inlineFilterInput}
                  autoCapitalize="none"
                  autoCorrect={false}
                  multiline={false}
                />
                {instituteFilter.length > 0 && (
                  <Pressable onPress={() => setInstituteFilter('')} hitSlop={8}>
                    <Text style={styles.clearBtnText}>✕</Text>
                  </Pressable>
                )}
              </View>
            )}

            {visibleInstitutes.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyTitle}>No institutes match your filter</Text>
                <Pressable onPress={() => setInstituteFilter('')} style={styles.secondaryBtn}>
                  <Text style={styles.secondaryBtnText}>Clear Filter</Text>
                </Pressable>
              </View>
            ) : (
              visibleInstitutes.map((inst) => (
                <Pressable
                  key={inst.id}
                  accessibilityRole="button"
                  onPress={() => handleSelectInstitute(inst)}
                  style={({ pressed }) => [styles.instituteCard, pressed && styles.pressed]}
                >
                  <View style={styles.instituteHeaderRow}>
                    <View style={styles.instituteIconBox}>
                      <Text style={styles.instituteIconTxt}>🏛️</Text>
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={styles.cardTitle}>{inst.name}</Text>
                      <Text style={styles.cardSub}>
                        {inst.city ? `${inst.city} · ` : ''}
                        {inst.fee_count} {inst.fee_count === 1 ? 'course sheet' : 'course sheets'}
                      </Text>
                    </View>
                    <Text style={styles.chevron}>›</Text>
                  </View>
                  <View style={styles.courseTagRow}>
                    {inst.courses.slice(0, 6).map((c) => (
                      <View key={c.id} style={styles.miniCourseTag}>
                        <Text style={styles.miniCourseTagText}>
                          {c.course_name}
                          {c.academic_year ? ` · ${c.academic_year}` : ''}
                        </Text>
                      </View>
                    ))}
                    {inst.courses.length > 6 && (
                      <View style={styles.miniCourseTag}>
                        <Text style={styles.miniCourseTagText}>
                          +{inst.courses.length - 6} more
                        </Text>
                      </View>
                    )}
                  </View>
                </Pressable>
              ))
            )}
          </View>
        ) : selectedCountry && selectedInstitute ? (
          /* STEP 3: COURSE SELECTOR + FULL RESPONSIVE DOCUMENT PREVIEW + SHARE */
          <View style={styles.section}>
            <View style={styles.stepTitleRow}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.sectionHeader}>STEP 3 · SELECT COURSE</Text>
                <Text style={[styles.instHeading, isCompact && { fontSize: 18 }]}>
                  {selectedInstitute.name}
                </Text>
                <Text style={styles.instSubheading}>
                  {selectedCountry.name}
                  {selectedInstitute.city ? ` · ${selectedInstitute.city}` : ''}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  setSelectedInstituteId(null);
                  setSelectedFeeId(null);
                }}
                style={styles.changeLinkBtn}
              >
                <Text style={styles.changeLinkText}>Change</Text>
              </Pressable>
            </View>

            {/* Course Selector Pills */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.coursePickerScroll}
            >
              {selectedInstitute.courses.map((courseItem) => {
                const active = selectedFee?.id === courseItem.id;
                const pdf = isPdfFeeItem(courseItem);
                return (
                  <Pressable
                    key={courseItem.id}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => setSelectedFeeId(courseItem.id)}
                    style={[styles.courseChip, active && styles.courseChipActive]}
                  >
                    <Text style={[styles.courseChipText, active && styles.courseChipTextActive]}>
                      {courseItem.course_name}
                      {courseItem.academic_year ? ` (${courseItem.academic_year})` : ''}
                    </Text>
                    <Text style={[styles.courseChipKind, active && styles.courseChipKindActive]}>
                      {pdf ? 'PDF' : 'IMG'}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>

            {/* Selected Fee Structure Document Card */}
            {selectedFee && (
              <View style={[styles.viewerCard, isCompact && { padding: 12 }]}>
                <View style={styles.viewerHeader}>
                  <View style={styles.viewerTagRow}>
                    <View style={styles.tagPrimary}>
                      <Text style={styles.tagPrimaryText}>{selectedFee.course_name}</Text>
                    </View>
                    {selectedFee.academic_year ? (
                      <View style={styles.tagNeutral}>
                        <Text style={styles.tagNeutralText}>{selectedFee.academic_year}</Text>
                      </View>
                    ) : null}
                    <View
                      style={[
                        styles.tagNeutral,
                        isPdfFeeItem(selectedFee) ? styles.pdfBadgeBg : styles.imgBadgeBg,
                      ]}
                    >
                      <Text
                        style={[
                          styles.tagNeutralText,
                          isPdfFeeItem(selectedFee) ? styles.pdfBadgeTxt : styles.imgBadgeTxt,
                        ]}
                      >
                        {isPdfFeeItem(selectedFee)
                          ? preview.feeId === selectedFee.id && preview.pdfTotalPages > 0
                            ? `PDF · ${preview.pdfTotalPages} ${preview.pdfTotalPages === 1 ? 'PAGE' : 'PAGES'}`
                            : 'PDF DOCUMENT'
                          : 'IMAGE SHEET'}
                      </Text>
                    </View>
                  </View>

                  {selectedFee.title ? (
                    <Text style={styles.viewerTitle}>{selectedFee.title}</Text>
                  ) : null}

                  <Text style={styles.viewerMeta} numberOfLines={2}>
                    {selectedFee.original_filename} · {formatFileSize(selectedFee.file_size)}
                    {selectedFee.updated_at ? ` · Updated ${formatUpdatedDate(selectedFee.updated_at)}` : ''}
                  </Text>
                </View>

                {selectedFee.notes ? (
                  <View style={styles.notesCallout}>
                    <Text style={styles.notesCalloutLabel}>ADMIN NOTES FOR CALLERS</Text>
                    <Text style={styles.notesCalloutText}>{selectedFee.notes}</Text>
                  </View>
                ) : null}

                {/* Primary Share Button right at top of preview OR below — let's show preview first, then crisp Share + Zoom/Open actions */}
                {preview.status === 'loading' || preview.feeId !== selectedFee.id ? (
                  <View style={styles.previewLoadingBox}>
                    <ActivityIndicator size="large" color={colors.primary} />
                    <Text style={styles.imageLoaderText}>
                      {isPdfFeeItem(selectedFee)
                        ? 'Downloading & rendering PDF pages...'
                        : 'Loading full fee structure image...'}
                    </Text>
                  </View>
                ) : preview.status === 'error' ? (
                  <View style={styles.previewErrorBox}>
                    <Text style={styles.emptyIcon}>⚠️</Text>
                    <Text style={styles.emptyTitle}>Preview could not load</Text>
                    <Text style={styles.emptySub}>
                      {preview.errorMessage || 'Check your internet connection and tap Retry.'}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => setPreviewReloadKey((k) => k + 1)}
                      style={[styles.secondaryBtn, { marginTop: 6, paddingHorizontal: 20 }]}
                    >
                      <Text style={styles.secondaryBtnText}>↻ Retry Preview</Text>
                    </Pressable>
                  </View>
                ) : !isPdfFeeItem(selectedFee) && preview.localUri ? (
                  /* FULL NATURAL-ASPECT-RATIO IMAGE PREVIEW */
                  <View style={styles.previewContentWrap}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Tap to open full-screen zoom view"
                      onPress={() => openLightbox(0)}
                      style={styles.fullImageContainer}
                    >
                      <Image
                        source={{ uri: preview.localUri }}
                        style={{
                          width: previewContentWidth,
                          height: fullImageDisplayHeight,
                        }}
                        resizeMode="contain"
                        onLoad={(e) => {
                          const src = e.nativeEvent?.source;
                          if (
                            src &&
                            src.width > 0 &&
                            src.height > 0 &&
                            (preview.naturalWidth === 0 || preview.naturalHeight === 0)
                          ) {
                            setPreview((prev) =>
                              prev.feeId === selectedFee.id
                                ? { ...prev, naturalWidth: src.width, naturalHeight: src.height }
                                : prev,
                            );
                          }
                        }}
                      />
                      <View style={styles.tapToZoomBanner}>
                        <Text style={styles.tapToZoomText}>Tap image to zoom full screen</Text>
                      </View>
                    </Pressable>
                  </View>
                ) : isPdfFeeItem(selectedFee) && preview.pdfPages.length > 0 ? (
                  /* NATIVE INLINE PDF PAGE RENDERER PREVIEW */
                  <View style={styles.pdfPagesList}>
                    {preview.pdfPages.map((page, idx) => {
                      const pageH = computeResponsiveMediaHeight(
                        page.width,
                        page.height,
                        previewContentWidth,
                        220,
                        1300,
                      );
                      return (
                        <Pressable
                          key={page.pageNumber}
                          accessibilityRole="button"
                          accessibilityLabel={`Zoom PDF page ${page.pageNumber}`}
                          onPress={() => openLightbox(idx)}
                          style={styles.pdfPageCard}
                        >
                          <View style={styles.pdfPageHeader}>
                            <Text style={styles.pdfPageHeaderText}>
                              Page {page.pageNumber} of {preview.pdfTotalPages || preview.pdfPages.length}
                            </Text>
                            <Text style={styles.pdfPageZoomHint}>Tap to zoom</Text>
                          </View>
                          <Image
                            source={{ uri: page.uri }}
                            style={{ width: previewContentWidth - 2, height: pageH }}
                            resizeMode="contain"
                          />
                        </Pressable>
                      );
                    })}
                    {preview.pdfTotalPages > preview.pdfPages.length && (
                      <View style={styles.morePagesBanner}>
                        <Text style={styles.morePagesText}>
                          Showing first {preview.pdfPages.length} of {preview.pdfTotalPages} pages.
                          Tap &ldquo;Open PDF App&rdquo; below to view all pages.
                        </Text>
                      </View>
                    )}
                  </View>
                ) : (
                  /* GRACEFUL PDF FALLBACK (if native PdfRenderer unavailable or PDF encrypted) */
                  <View style={styles.pdfFallbackBox}>
                    <View style={styles.pdfBigBadge}>
                      <Text style={styles.pdfBigBadgeText}>PDF</Text>
                    </View>
                    <Text style={styles.pdfFilename} numberOfLines={2}>
                      {selectedFee.original_filename}
                    </Text>
                    <Text style={styles.pdfHint}>
                      Ready to view or share with students via WhatsApp or any installed app.
                    </Text>
                  </View>
                )}

                {/* Responsive Action Bar: Prominent Share Button + Clean Single-Line Secondary Row */}
                <View style={styles.actionStack}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Share fee structure to student via WhatsApp or other apps"
                    disabled={sharingFeeId === selectedFee.id}
                    onPress={() => handleShareFeeSheet(selectedFee)}
                    style={({ pressed }) => [styles.sharePrimaryBtn, pressed && styles.pressed]}
                  >
                    {sharingFeeId === selectedFee.id ? (
                      <View style={styles.btnSpinnerRow}>
                        <ActivityIndicator size="small" color="#FFFFFF" />
                        <Text style={styles.sharePrimaryBtnText}>Preparing file to share...</Text>
                      </View>
                    ) : (
                      <Text
                        style={styles.sharePrimaryBtnText}
                        numberOfLines={1}
                        adjustsFontSizeToFit
                      >
                        📤 Share to Student (WhatsApp / All Apps)
                      </Text>
                    )}
                  </Pressable>

                  <View style={styles.secondaryActionRow}>
                    {lightboxSlides.length > 0 && (
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => openLightbox(0)}
                        style={({ pressed }) => [
                          styles.outlineActionBtn,
                          pressed && styles.pressed,
                        ]}
                      >
                        <Text
                          style={styles.outlineActionText}
                          numberOfLines={1}
                          adjustsFontSizeToFit
                        >
                          🔍 Full Screen
                        </Text>
                      </Pressable>
                    )}

                    <Pressable
                      accessibilityRole="button"
                      disabled={openingFeeId === selectedFee.id}
                      onPress={() => handleOpenExternalFile(selectedFee)}
                      style={({ pressed }) => [
                        styles.outlineActionBtn,
                        pressed && styles.pressed,
                      ]}
                    >
                      {openingFeeId === selectedFee.id ? (
                        <ActivityIndicator size="small" color={colors.primary} />
                      ) : (
                        <Text
                          style={styles.outlineActionText}
                          numberOfLines={1}
                          adjustsFontSizeToFit
                        >
                          {isPdfFeeItem(selectedFee) ? '📄 Open PDF App' : '↗ Open Viewer'}
                        </Text>
                      )}
                    </Pressable>
                  </View>
                </View>
              </View>
            )}
          </View>
        ) : null}
      </KeyboardAwareContainer>

      {/* Full-Screen Zoom Lightbox (works for BOTH Images & Rendered PDF Pages!) */}
      {selectedFee && activeLightboxSlide && (
        <Modal
          visible={lightboxState.visible}
          transparent={false}
          animationType="fade"
          onRequestClose={() => setLightboxState((prev) => ({ ...prev, visible: false }))}
        >
          <SafeAreaView style={styles.lightboxContainer} edges={['top', 'bottom']}>
            <View style={styles.lightboxHeader}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.lightboxTitle} numberOfLines={1}>
                  {selectedFee.institute_name}
                </Text>
                <Text style={styles.lightboxSub} numberOfLines={1}>
                  {selectedFee.course_name} · {activeLightboxSlide.label}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close full screen view"
                onPress={() => setLightboxState((prev) => ({ ...prev, visible: false }))}
                style={styles.lightboxCloseBtn}
              >
                <Text style={styles.lightboxCloseText}>✕</Text>
              </Pressable>
            </View>

            <ScrollView
              style={{ flex: 1 }}
              contentContainerStyle={styles.lightboxScroll}
              maximumZoomScale={4}
              minimumZoomScale={1}
              centerContent
            >
              <Image
                source={{ uri: activeLightboxSlide.uri }}
                style={{
                  width: windowWidth - 12,
                  height: windowHeight * 0.72,
                }}
                resizeMode="contain"
              />
            </ScrollView>

            {lightboxSlides.length > 1 && (
              <View style={styles.lightboxPager}>
                <Pressable
                  disabled={lightboxState.pageIndex <= 0}
                  onPress={() =>
                    setLightboxState((prev) => ({
                      ...prev,
                      pageIndex: Math.max(0, prev.pageIndex - 1),
                    }))
                  }
                  style={[
                    styles.lightboxPagerBtn,
                    lightboxState.pageIndex <= 0 && styles.lightboxPagerDisabled,
                  ]}
                >
                  <Text style={styles.lightboxPagerText}>‹ Prev</Text>
                </Pressable>
                <Text style={styles.lightboxPagerCount}>
                  Page {lightboxState.pageIndex + 1} / {lightboxSlides.length}
                </Text>
                <Pressable
                  disabled={lightboxState.pageIndex >= lightboxSlides.length - 1}
                  onPress={() =>
                    setLightboxState((prev) => ({
                      ...prev,
                      pageIndex: Math.min(lightboxSlides.length - 1, prev.pageIndex + 1),
                    }))
                  }
                  style={[
                    styles.lightboxPagerBtn,
                    lightboxState.pageIndex >= lightboxSlides.length - 1 &&
                      styles.lightboxPagerDisabled,
                  ]}
                >
                  <Text style={styles.lightboxPagerText}>Next ›</Text>
                </Pressable>
              </View>
            )}

            <View style={styles.lightboxFooter}>
              <Pressable
                accessibilityRole="button"
                disabled={sharingFeeId === selectedFee.id}
                onPress={() => handleShareFeeSheet(selectedFee)}
                style={[styles.lightboxShareBtn, { flex: 1 }]}
              >
                <Text style={styles.lightboxActionText} numberOfLines={1}>
                  {sharingFeeId === selectedFee.id ? 'Sharing...' : '📤 Share'}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={openingFeeId === selectedFee.id}
                onPress={() => handleOpenExternalFile(selectedFee)}
                style={[styles.lightboxActionBtn, { flex: 1 }]}
              >
                <Text style={styles.lightboxActionText} numberOfLines={1}>
                  {openingFeeId === selectedFee.id ? 'Opening...' : '↗ Open App'}
                </Text>
              </Pressable>
            </View>
          </SafeAreaView>
        </Modal>
      )}
    </SafeAreaView>
  );
}

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.background },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingVertical: 11,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      backgroundColor: colors.surface,
    },
    headerTextCol: { flex: 1, minWidth: 0 },
    headerTitle: { color: colors.text, fontSize: 18, fontWeight: '700' },
    headerSub: { color: colors.muted, fontSize: 12, marginTop: 2 },
    refreshBtn: {
      width: 38,
      height: 38,
      borderRadius: 11,
      backgroundColor: colors.surfaceMuted,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    refreshBtnText: { color: colors.primary, fontSize: 19, fontWeight: '700' },

    scrollContent: { paddingBottom: 42, gap: 12 },

    searchBox: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 13,
      paddingHorizontal: 12,
      height: 46,
    },
    searchIcon: { fontSize: 15, flexShrink: 0 },
    searchInput: {
      flex: 1,
      minWidth: 0,
      color: colors.text,
      fontSize: 13.5,
      paddingVertical: 0,
      includeFontPadding: false,
      textAlignVertical: 'center',
    },
    clearBtn: { padding: 4, flexShrink: 0 },
    clearBtnText: { color: colors.muted, fontSize: 15, fontWeight: '700' },

    stepperOuter: { flexGrow: 0 },
    stepperScroll: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingVertical: 2,
    },
    stepPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 10,
      paddingVertical: 7,
      borderRadius: 999,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    stepPillActive: {
      backgroundColor: colors.accentSoft,
      borderColor: colors.primary,
    },
    stepPillDisabled: { opacity: 0.45 },
    stepNum: {
      width: 18,
      height: 18,
      borderRadius: 9,
      backgroundColor: colors.surfaceMuted,
      color: colors.text,
      fontSize: 11,
      fontWeight: '800',
      textAlign: 'center',
      lineHeight: 18,
      overflow: 'hidden',
    },
    stepNumActive: { backgroundColor: colors.primary, color: '#FFFFFF' },
    stepLabel: { color: colors.secondary, fontSize: 12.5, fontWeight: '600' },
    stepLabelActive: { color: colors.primary, fontWeight: '700' },
    stepArrow: { color: colors.muted, fontSize: 15, fontWeight: '700' },

    section: { gap: 12 },
    sectionHeader: {
      color: colors.muted,
      fontSize: 11,
      fontWeight: '700',
      letterSpacing: 1,
    },
    stepTitleRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      gap: 10,
    },
    instHeading: { color: colors.text, fontSize: 19.5, fontWeight: '700', marginTop: 3, lineHeight: 25 },
    instSubheading: { color: colors.muted, fontSize: 13, marginTop: 2 },
    changeLinkBtn: {
      paddingHorizontal: 11,
      paddingVertical: 7,
      borderRadius: 9,
      backgroundColor: colors.accentSoft,
      flexShrink: 0,
    },
    changeLinkText: { color: colors.primary, fontSize: 12, fontWeight: '700' },

    countryGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
    },
    countryCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 15,
      padding: 14,
      gap: 7,
    },
    countryCardTop: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    countryCodeChip: {
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: 9,
      backgroundColor: colors.accentSoft,
    },
    countryCodeText: { color: colors.primary, fontSize: 12.5, fontWeight: '800', letterSpacing: 0.5 },
    countryName: { color: colors.text, fontSize: 15.5, fontWeight: '700', lineHeight: 20 },
    countryMeta: { color: colors.muted, fontSize: 12, lineHeight: 16 },

    inlineFilterBox: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      paddingHorizontal: 12,
      height: 44,
    },
    inlineFilterInput: {
      flex: 1,
      minWidth: 0,
      color: colors.text,
      fontSize: 13.5,
      paddingVertical: 0,
      includeFontPadding: false,
      textAlignVertical: 'center',
    },

    instituteCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 15,
      padding: 14,
      gap: 10,
    },
    instituteHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 11 },
    instituteIconBox: {
      width: 40,
      height: 40,
      borderRadius: 11,
      backgroundColor: colors.accentSoft,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    instituteIconTxt: { fontSize: 19 },
    courseTagRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    miniCourseTag: {
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: 8,
      backgroundColor: colors.surfaceMuted,
      borderWidth: 1,
      borderColor: colors.border,
    },
    miniCourseTagText: { color: colors.secondary, fontSize: 11.5, fontWeight: '600' },

    listCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 11,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 14,
      padding: 13,
    },
    typeBadgeIcon: {
      width: 40,
      height: 40,
      borderRadius: 10,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    pdfBadgeBg: { backgroundColor: colors.dangerSoft },
    pdfBadgeTxt: { color: colors.danger },
    imgBadgeBg: { backgroundColor: colors.accentSoft },
    imgBadgeTxt: { color: colors.primary },
    typeBadgeText: { fontSize: 11, fontWeight: '800', letterSpacing: 0.4 },
    cardTitle: { color: colors.text, fontSize: 15, fontWeight: '700', lineHeight: 20 },
    cardSub: { color: colors.muted, fontSize: 12.5, marginTop: 2, lineHeight: 17 },
    chevron: { color: colors.muted, fontSize: 21, fontWeight: '600', paddingLeft: 4, flexShrink: 0 },

    coursePickerScroll: {
      flexDirection: 'row',
      gap: 8,
      paddingVertical: 2,
    },
    courseChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 13,
      paddingVertical: 9,
      borderRadius: 11,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    courseChipActive: {
      backgroundColor: colors.primary,
      borderColor: colors.primary,
    },
    courseChipText: { color: colors.text, fontSize: 13, fontWeight: '600' },
    courseChipTextActive: { color: '#FFFFFF', fontWeight: '700' },
    courseChipKind: {
      fontSize: 10,
      fontWeight: '800',
      color: colors.muted,
      backgroundColor: colors.surfaceMuted,
      paddingHorizontal: 5,
      paddingVertical: 2,
      borderRadius: 5,
      overflow: 'hidden',
    },
    courseChipKindActive: {
      color: '#FFFFFF',
      backgroundColor: 'rgba(255,255,255,0.22)',
    },

    viewerCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 16,
      padding: 15,
      gap: 13,
    },
    viewerHeader: { gap: 6 },
    viewerTagRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    tagPrimary: {
      backgroundColor: colors.accentSoft,
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: 7,
    },
    tagPrimaryText: { color: colors.primary, fontSize: 11, fontWeight: '700' },
    tagNeutral: {
      backgroundColor: colors.surfaceMuted,
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: 7,
    },
    tagNeutralText: { color: colors.secondary, fontSize: 11, fontWeight: '700' },
    viewerTitle: { color: colors.text, fontSize: 15.5, fontWeight: '700', marginTop: 2 },
    viewerMeta: { color: colors.muted, fontSize: 12, lineHeight: 17 },

    notesCallout: {
      backgroundColor: colors.warningSoft,
      borderRadius: 11,
      padding: 12,
      gap: 4,
    },
    notesCalloutLabel: {
      color: colors.warning,
      fontSize: 10.5,
      fontWeight: '800',
      letterSpacing: 0.7,
    },
    notesCalloutText: { color: colors.text, fontSize: 13, lineHeight: 19 },

    previewLoadingBox: {
      minHeight: 220,
      borderRadius: 13,
      backgroundColor: colors.surfaceMuted,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
      padding: 24,
      gap: 10,
    },
    previewErrorBox: {
      minHeight: 200,
      borderRadius: 13,
      backgroundColor: colors.surfaceMuted,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
      padding: 22,
      gap: 8,
    },
    imageLoaderText: { color: colors.muted, fontSize: 13, textAlign: 'center' },

    previewContentWrap: { alignItems: 'center' },
    fullImageContainer: {
      width: '100%',
      borderRadius: 13,
      overflow: 'hidden',
      backgroundColor: colors.surfaceMuted,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
    },
    tapToZoomBanner: {
      width: '100%',
      paddingVertical: 8,
      backgroundColor: colors.surfaceMuted,
      borderTopWidth: 1,
      borderTopColor: colors.border,
      alignItems: 'center',
    },
    tapToZoomText: { color: colors.muted, fontSize: 11.5, fontWeight: '600' },

    pdfPagesList: { gap: 12 },
    pdfPageCard: {
      width: '100%',
      borderRadius: 13,
      overflow: 'hidden',
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: '#FFFFFF',
    },
    pdfPageHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 12,
      paddingVertical: 7,
      backgroundColor: colors.surfaceMuted,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    pdfPageHeaderText: { color: colors.text, fontSize: 12, fontWeight: '700' },
    pdfPageZoomHint: { color: colors.primary, fontSize: 11.5, fontWeight: '600' },
    morePagesBanner: {
      padding: 12,
      borderRadius: 10,
      backgroundColor: colors.accentSoft,
    },
    morePagesText: { color: colors.primary, fontSize: 12.5, lineHeight: 18, textAlign: 'center' },

    pdfFallbackBox: {
      alignItems: 'center',
      backgroundColor: colors.surfaceMuted,
      borderRadius: 13,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 20,
      gap: 8,
    },
    pdfBigBadge: {
      width: 56,
      height: 56,
      borderRadius: 14,
      backgroundColor: colors.dangerSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pdfBigBadgeText: { color: colors.danger, fontSize: 16, fontWeight: '800', letterSpacing: 0.8 },
    pdfFilename: { color: colors.text, fontSize: 14, fontWeight: '700', textAlign: 'center' },
    pdfHint: { color: colors.muted, fontSize: 12.5, textAlign: 'center', lineHeight: 18 },

    actionStack: { gap: 10, marginTop: 2 },
    sharePrimaryBtn: {
      backgroundColor: '#16A34A',
      borderRadius: 13,
      minHeight: 48,
      paddingVertical: 12,
      paddingHorizontal: 14,
      alignItems: 'center',
      justifyContent: 'center',
    },
    sharePrimaryBtnText: {
      color: '#FFFFFF',
      fontSize: 14.5,
      fontWeight: '700',
      textAlign: 'center',
    },
    secondaryActionRow: {
      flexDirection: 'row',
      gap: 10,
    },
    outlineActionBtn: {
      flex: 1,
      minHeight: 44,
      borderRadius: 12,
      backgroundColor: colors.accentSoft,
      borderWidth: 1,
      borderColor: colors.border,
      paddingHorizontal: 10,
      paddingVertical: 10,
      alignItems: 'center',
      justifyContent: 'center',
    },
    outlineActionText: {
      color: colors.primary,
      fontSize: 13.5,
      fontWeight: '700',
      textAlign: 'center',
    },

    primaryBtn: {
      backgroundColor: colors.primary,
      borderRadius: 12,
      minHeight: 46,
      paddingVertical: 12,
      paddingHorizontal: 16,
      alignItems: 'center',
      justifyContent: 'center',
    },
    primaryBtnText: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
    secondaryBtn: {
      backgroundColor: colors.accentSoft,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      minHeight: 44,
      paddingVertical: 10,
      paddingHorizontal: 14,
      alignItems: 'center',
      justifyContent: 'center',
    },
    secondaryBtnText: { color: colors.primary, fontSize: 13.5, fontWeight: '700' },
    fullWidthBtn: { width: '100%' },
    btnSpinnerRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },

    centerBox: { paddingVertical: 56, alignItems: 'center', gap: 12 },
    centerSubtitle: { color: colors.muted, fontSize: 14 },
    emptyCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 16,
      padding: 24,
      alignItems: 'center',
      gap: 8,
    },
    emptyIcon: { fontSize: 32 },
    emptyTitle: { color: colors.text, fontSize: 16, fontWeight: '700', textAlign: 'center' },
    emptySub: { color: colors.muted, fontSize: 13, textAlign: 'center', lineHeight: 19 },
    pressed: { opacity: 0.78 },

    lightboxContainer: { flex: 1, backgroundColor: '#050811' },
    lightboxHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: 16,
      paddingVertical: 12,
      borderBottomWidth: 1,
      borderBottomColor: 'rgba(255,255,255,0.12)',
    },
    lightboxTitle: { color: '#FFFFFF', fontSize: 15.5, fontWeight: '700' },
    lightboxSub: { color: '#94A3B8', fontSize: 12, marginTop: 2 },
    lightboxCloseBtn: {
      width: 38,
      height: 38,
      borderRadius: 19,
      backgroundColor: 'rgba(255,255,255,0.14)',
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    lightboxCloseText: { color: '#FFFFFF', fontSize: 17, fontWeight: '700' },
    lightboxScroll: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 6 },
    lightboxPager: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 16,
      paddingVertical: 10,
      borderTopWidth: 1,
      borderTopColor: 'rgba(255,255,255,0.1)',
    },
    lightboxPagerBtn: {
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: 10,
      backgroundColor: 'rgba(255,255,255,0.14)',
    },
    lightboxPagerDisabled: { opacity: 0.35 },
    lightboxPagerText: { color: '#FFFFFF', fontSize: 13.5, fontWeight: '700' },
    lightboxPagerCount: { color: '#CBD5E1', fontSize: 13, fontWeight: '600' },
    lightboxFooter: {
      flexDirection: 'row',
      gap: 10,
      padding: 14,
      borderTopWidth: 1,
      borderTopColor: 'rgba(255,255,255,0.12)',
    },
    lightboxShareBtn: {
      backgroundColor: '#16A34A',
      borderRadius: 12,
      paddingVertical: 13,
      alignItems: 'center',
    },
    lightboxActionBtn: {
      backgroundColor: colors.primary,
      borderRadius: 12,
      paddingVertical: 13,
      alignItems: 'center',
    },
    lightboxActionText: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
  });
