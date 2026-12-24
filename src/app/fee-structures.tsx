import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Dimensions,
  Image,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { AnimatedBackButton } from '@/components/AnimatedBackButton';
import { KeyboardAwareContainer } from '@/components/KeyboardAwareContainer';
import { useAuth } from '@/context/AuthContext';
import { useAppStyles, useAppTheme, type AppColors } from '@/context/AppThemeContext';
import { cleanupNoticeAttachmentCache } from '@/services/noticeAttachments';
import {
  feeStructureImageSource,
  fetchFeeStructureCatalog,
  filterInstitutesByQuery,
  formatFileSize,
  isPdfFeeItem,
  openFeeStructureFile,
  searchFeeCatalog,
  type FeeCountryGroup,
  type FeeInstituteGroup,
  type FeeStructureItem,
} from '@/services/feeStructures';

function formatUpdatedDate(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
}

export default function FeeStructuresScreen() {
  const { token } = useAuth();
  const { colors } = useAppTheme();
  const styles = useAppStyles(createStyles);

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

  const [openingFeeId, setOpeningFeeId] = useState<number | null>(null);
  const [imageLoading, setImageLoading] = useState(false);
  const [imageError, setImageError] = useState(false);
  const [lightboxVisible, setLightboxVisible] = useState(false);

  const fileControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fileControllerRef.current = controller;
    void cleanupNoticeAttachmentCache();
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
    loadCatalog().finally(() => setRefreshing(false));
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

  useEffect(() => {
    setImageError(false);
    setImageLoading(Boolean(selectedFee && !isPdfFeeItem(selectedFee)));
  }, [selectedFee?.id]);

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
    // Auto-select the first course so single-course institutes display the fee sheet immediately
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

  const handleOpenExternalFile = async (item: FeeStructureItem) => {
    if (!token) {
      Alert.alert('Sign in required', 'Please sign in again to open this fee structure.');
      return;
    }
    if (openingFeeId === item.id) return;
    setOpeningFeeId(item.id);
    try {
      await openFeeStructureFile(item, token, fileControllerRef.current?.signal);
    } catch (err) {
      if (!fileControllerRef.current?.signal.aborted) {
        Alert.alert(
          'Unable to open file',
          err instanceof Error ? err.message : 'Could not open this fee structure document.',
        );
      }
    } finally {
      setOpeningFeeId((prev) => (prev === item.id ? null : prev));
    }
  };

  const screenDims = Dimensions.get('window');

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      {/* Top Header */}
      <View style={styles.header}>
        <AnimatedBackButton onPress={handleBackNavigation} />
        <View style={styles.headerTextCol}>
          <Text style={styles.headerTitle} numberOfLines={1}>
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
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={colors.primary}
          />
        }
      >
        {/* Instant Global Search */}
        <View style={styles.searchBox}>
          <Text style={styles.searchIcon}>🔍</Text>
          <TextInput
            value={globalQuery}
            onChangeText={setGlobalQuery}
            placeholder="Search country, institute, city, or course (e.g. MBBS)..."
            placeholderTextColor={colors.placeholder}
            style={styles.searchInput}
            returnKeyType="search"
            autoCapitalize="none"
            autoCorrect={false}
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

        {/* Stepper Breadcrumb (hidden during active global search) */}
        {globalQuery.trim().length === 0 && (
          <View style={styles.stepperCard}>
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
              <Text
                style={[styles.stepLabel, currentStep === 1 && styles.stepLabelActive]}
                numberOfLines={1}
              >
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
                {selectedInstitute ? selectedInstitute.name : 'Institute'}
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
              <Text
                style={[styles.stepLabel, currentStep === 3 && styles.stepLabelActive]}
                numberOfLines={1}
              >
                {selectedFee ? selectedFee.course_name : 'Course'}
              </Text>
            </View>
          </View>
        )}

        {/* Loading / Error State */}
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
            <Pressable style={styles.primaryBtn} onPress={onRefresh}>
              <Text style={styles.primaryBtnText}>Try Again</Text>
            </Pressable>
          </View>
        ) : countries.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyIcon}>🏛️</Text>
            <Text style={styles.emptyTitle}>No fee structures uploaded yet</Text>
            <Text style={styles.emptySub}>
              Once Admin uploads institute fee sheets (JPEG or PDF) in Vaani CRM, they will appear
              here automatically by Country → Institute → Course.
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
                <Text style={styles.emptyTitle}>No matches for &ldquo;{globalQuery.trim()}&rdquo;</Text>
                <Text style={styles.emptySub}>
                  Try searching by country name, university name, city, or course (like MBBS or MBA).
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
                    <View style={[styles.typeBadgeIcon, pdf ? styles.pdfBadgeBg : styles.imgBadgeBg]}>
                      <Text style={[styles.typeBadgeText, pdf ? styles.pdfBadgeTxt : styles.imgBadgeTxt]}>
                        {pdf ? 'PDF' : 'IMG'}
                      </Text>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.cardTitle} numberOfLines={2}>
                        {institute.name}
                      </Text>
                      <Text style={styles.cardSub} numberOfLines={1}>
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
            <View style={styles.countryGrid}>
              {countries.map((country) => (
                <Pressable
                  key={country.id}
                  accessibilityRole="button"
                  accessibilityLabel={`Select ${country.name}`}
                  onPress={() => handleSelectCountry(country)}
                  style={({ pressed }) => [styles.countryCard, pressed && styles.pressed]}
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
                  <Text style={styles.countryMeta}>
                    {country.institute_count}{' '}
                    {country.institute_count === 1 ? 'institute' : 'institutes'} ·{' '}
                    {country.fee_count} {country.fee_count === 1 ? 'sheet' : 'sheets'}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>
        ) : currentStep === 2 && selectedCountry ? (
          /* STEP 2: SELECT INSTITUTE INSIDE COUNTRY */
          <View style={styles.section}>
            <View style={styles.stepTitleRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.sectionHeader}>
                  STEP 2 · SELECT INSTITUTE IN {selectedCountry.name.toUpperCase()}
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
                  placeholder={`Filter institutes in ${selectedCountry.name}...`}
                  placeholderTextColor={colors.placeholder}
                  style={styles.inlineFilterInput}
                  autoCapitalize="none"
                  autoCorrect={false}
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
                    <View style={{ flex: 1 }}>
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
          /* STEP 3: SELECT COURSE & VIEW FEE STRUCTURE DOCUMENT */
          <View style={styles.section}>
            <View style={styles.stepTitleRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.sectionHeader}>STEP 3 · SELECT COURSE</Text>
                <Text style={styles.instHeading}>{selectedInstitute.name}</Text>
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
                <Text style={styles.changeLinkText}>Change Institute</Text>
              </Pressable>
            </View>

            {/* Course Selector Pills */}
            <View style={styles.coursePickerWrap}>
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
                      {pdf ? 'PDF' : 'JPG'}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {/* Selected Fee Structure Document Viewer */}
            {selectedFee && (
              <View style={styles.viewerCard}>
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
                        {isPdfFeeItem(selectedFee) ? 'PDF DOCUMENT' : 'IMAGE SHEET'}
                      </Text>
                    </View>
                  </View>

                  {selectedFee.title ? (
                    <Text style={styles.viewerTitle}>{selectedFee.title}</Text>
                  ) : null}

                  <Text style={styles.viewerMeta}>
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

                {/* Document Body: Inline Image Preview OR PDF Action Card */}
                {!isPdfFeeItem(selectedFee) && token ? (
                  <View style={styles.imagePreviewSection}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Zoom fee structure image"
                      onPress={() => setLightboxVisible(true)}
                      style={styles.imageFrame}
                    >
                      {imageLoading && !imageError && (
                        <View style={styles.imageLoaderOverlay}>
                          <ActivityIndicator size="large" color={colors.primary} />
                          <Text style={styles.imageLoaderText}>Loading fee sheet...</Text>
                        </View>
                      )}
                      {imageError ? (
                        <View style={styles.imageErrorBox}>
                          <Text style={styles.emptyIcon}>🖼️</Text>
                          <Text style={styles.emptySub}>
                            Inline preview could not load. Tap below to open in your device viewer.
                          </Text>
                        </View>
                      ) : (
                        <Image
                          source={feeStructureImageSource(selectedFee.id, token)}
                          style={styles.feeImage}
                          resizeMode="contain"
                          onLoadStart={() => setImageLoading(true)}
                          onLoadEnd={() => setImageLoading(false)}
                          onError={() => {
                            setImageLoading(false);
                            setImageError(true);
                          }}
                        />
                      )}
                    </Pressable>

                    <View style={styles.actionBtnRow}>
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => setLightboxVisible(true)}
                        style={({ pressed }) => [styles.primaryBtn, { flex: 1 }, pressed && styles.pressed]}
                      >
                        <Text style={styles.primaryBtnText}>🔍 Full Screen View</Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        disabled={openingFeeId === selectedFee.id}
                        onPress={() => handleOpenExternalFile(selectedFee)}
                        style={({ pressed }) => [styles.secondaryBtn, { flex: 1 }, pressed && styles.pressed]}
                      >
                        {openingFeeId === selectedFee.id ? (
                          <ActivityIndicator size="small" color={colors.primary} />
                        ) : (
                          <Text style={styles.secondaryBtnText}>↗ Open / Zoom App</Text>
                        )}
                      </Pressable>
                    </View>
                  </View>
                ) : (
                  <View style={styles.pdfViewerBox}>
                    <View style={styles.pdfBigBadge}>
                      <Text style={styles.pdfBigBadgeText}>PDF</Text>
                    </View>
                    <Text style={styles.pdfFilename} numberOfLines={2}>
                      {selectedFee.original_filename}
                    </Text>
                    <Text style={styles.pdfHint}>
                      Tap below to securely download and open this fee structure PDF in your phone&apos;s PDF viewer.
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      disabled={openingFeeId === selectedFee.id}
                      onPress={() => handleOpenExternalFile(selectedFee)}
                      style={({ pressed }) => [
                        styles.primaryBtn,
                        styles.fullWidthBtn,
                        pressed && styles.pressed,
                      ]}
                    >
                      {openingFeeId === selectedFee.id ? (
                        <View style={styles.btnSpinnerRow}>
                          <ActivityIndicator size="small" color="#FFFFFF" />
                          <Text style={styles.primaryBtnText}>Opening PDF...</Text>
                        </View>
                      ) : (
                        <Text style={styles.primaryBtnText}>📄 Open Fee Structure PDF</Text>
                      )}
                    </Pressable>
                  </View>
                )}
              </View>
            )}
          </View>
        ) : null}
      </KeyboardAwareContainer>

      {/* Full-Screen Image Lightbox Modal */}
      {selectedFee && !isPdfFeeItem(selectedFee) && token && (
        <Modal
          visible={lightboxVisible}
          transparent={false}
          animationType="fade"
          onRequestClose={() => setLightboxVisible(false)}
        >
          <SafeAreaView style={styles.lightboxContainer} edges={['top', 'bottom']}>
            <View style={styles.lightboxHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.lightboxTitle} numberOfLines={1}>
                  {selectedFee.institute_name}
                </Text>
                <Text style={styles.lightboxSub} numberOfLines={1}>
                  {selectedFee.country_name} · {selectedFee.course_name}
                  {selectedFee.academic_year ? ` (${selectedFee.academic_year})` : ''}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close full screen view"
                onPress={() => setLightboxVisible(false)}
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
                source={feeStructureImageSource(selectedFee.id, token)}
                style={{
                  width: screenDims.width - 16,
                  height: screenDims.height * 0.72,
                }}
                resizeMode="contain"
              />
            </ScrollView>

            <View style={styles.lightboxFooter}>
              <Pressable
                accessibilityRole="button"
                disabled={openingFeeId === selectedFee.id}
                onPress={() => handleOpenExternalFile(selectedFee)}
                style={styles.lightboxActionBtn}
              >
                <Text style={styles.lightboxActionText}>
                  {openingFeeId === selectedFee.id
                    ? 'Opening...'
                    : '↗ Open in Device Image Viewer (Pinch Zoom)'}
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
      gap: 12,
      paddingHorizontal: 16,
      paddingVertical: 12,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      backgroundColor: colors.surface,
    },
    headerTextCol: { flex: 1 },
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
    },
    refreshBtnText: { color: colors.primary, fontSize: 19, fontWeight: '700' },

    scrollContent: { padding: 16, paddingBottom: 40, gap: 14 },

    searchBox: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 14,
      paddingHorizontal: 13,
      minHeight: 48,
    },
    searchIcon: { fontSize: 15 },
    searchInput: {
      flex: 1,
      color: colors.text,
      fontSize: 14,
      paddingVertical: 10,
    },
    clearBtn: { padding: 4 },
    clearBtnText: { color: colors.muted, fontSize: 15, fontWeight: '700' },

    stepperCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 14,
      padding: 8,
    },
    stepPill: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 8,
      paddingVertical: 7,
      borderRadius: 10,
      backgroundColor: colors.surfaceMuted,
    },
    stepPillActive: {
      backgroundColor: colors.accentSoft,
      borderWidth: 1,
      borderColor: colors.primary,
    },
    stepPillDisabled: { opacity: 0.45 },
    stepNum: {
      width: 18,
      height: 18,
      borderRadius: 9,
      backgroundColor: colors.border,
      color: colors.text,
      fontSize: 11,
      fontWeight: '800',
      textAlign: 'center',
      lineHeight: 18,
      overflow: 'hidden',
    },
    stepNumActive: { backgroundColor: colors.primary, color: '#FFFFFF' },
    stepLabel: { flex: 1, color: colors.secondary, fontSize: 12, fontWeight: '600' },
    stepLabelActive: { color: colors.primary, fontWeight: '700' },
    stepArrow: { color: colors.muted, fontSize: 16, fontWeight: '700' },

    section: { gap: 12 },
    sectionHeader: {
      color: colors.muted,
      fontSize: 11.5,
      fontWeight: '700',
      letterSpacing: 1.1,
    },
    stepTitleRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      gap: 10,
    },
    instHeading: { color: colors.text, fontSize: 20, fontWeight: '700', marginTop: 4 },
    instSubheading: { color: colors.muted, fontSize: 13, marginTop: 2 },
    changeLinkBtn: {
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 9,
      backgroundColor: colors.accentSoft,
    },
    changeLinkText: { color: colors.primary, fontSize: 12, fontWeight: '700' },

    countryGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 12,
    },
    countryCard: {
      width: '48%',
      flexGrow: 1,
      minWidth: 150,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 16,
      padding: 15,
      gap: 8,
    },
    countryCardTop: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    countryCodeChip: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 10,
      backgroundColor: colors.accentSoft,
    },
    countryCodeText: { color: colors.primary, fontSize: 13, fontWeight: '800', letterSpacing: 0.6 },
    countryName: { color: colors.text, fontSize: 16, fontWeight: '700', lineHeight: 21 },
    countryMeta: { color: colors.muted, fontSize: 12 },

    inlineFilterBox: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      paddingHorizontal: 12,
      minHeight: 44,
    },
    inlineFilterInput: { flex: 1, color: colors.text, fontSize: 14, paddingVertical: 8 },

    instituteCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 16,
      padding: 15,
      gap: 10,
    },
    instituteHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    instituteIconBox: {
      width: 42,
      height: 42,
      borderRadius: 12,
      backgroundColor: colors.accentSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    instituteIconTxt: { fontSize: 20 },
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
      gap: 12,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 15,
      padding: 14,
    },
    typeBadgeIcon: {
      width: 42,
      height: 42,
      borderRadius: 11,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pdfBadgeBg: { backgroundColor: colors.dangerSoft },
    pdfBadgeTxt: { color: colors.danger },
    imgBadgeBg: { backgroundColor: colors.accentSoft },
    imgBadgeTxt: { color: colors.primary },
    typeBadgeText: { fontSize: 11, fontWeight: '800', letterSpacing: 0.4 },
    cardTitle: { color: colors.text, fontSize: 15.5, fontWeight: '700' },
    cardSub: { color: colors.muted, fontSize: 12.5, marginTop: 2 },
    chevron: { color: colors.muted, fontSize: 22, fontWeight: '600', paddingLeft: 4 },

    coursePickerWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    courseChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 13,
      paddingVertical: 9,
      borderRadius: 12,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    courseChipActive: {
      backgroundColor: colors.primary,
      borderColor: colors.primary,
    },
    courseChipText: { color: colors.text, fontSize: 13.5, fontWeight: '600' },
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
      borderRadius: 18,
      padding: 16,
      gap: 14,
    },
    viewerHeader: { gap: 6 },
    viewerTagRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    tagPrimary: {
      backgroundColor: colors.accentSoft,
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: 8,
    },
    tagPrimaryText: { color: colors.primary, fontSize: 11.5, fontWeight: '700' },
    tagNeutral: {
      backgroundColor: colors.surfaceMuted,
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: 8,
    },
    tagNeutralText: { color: colors.secondary, fontSize: 11, fontWeight: '700' },
    viewerTitle: { color: colors.text, fontSize: 16, fontWeight: '700', marginTop: 2 },
    viewerMeta: { color: colors.muted, fontSize: 12 },

    notesCallout: {
      backgroundColor: colors.warningSoft,
      borderRadius: 12,
      padding: 12,
      gap: 4,
    },
    notesCalloutLabel: {
      color: colors.warning,
      fontSize: 10.5,
      fontWeight: '800',
      letterSpacing: 0.7,
    },
    notesCalloutText: { color: colors.text, fontSize: 13.5, lineHeight: 20 },

    imagePreviewSection: { gap: 12 },
    imageFrame: {
      width: '100%',
      height: 360,
      borderRadius: 14,
      overflow: 'hidden',
      backgroundColor: colors.surfaceMuted,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    feeImage: { width: '100%', height: '100%' },
    imageLoaderOverlay: {
      position: 'absolute',
      inset: 0,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      zIndex: 2,
    },
    imageLoaderText: { color: colors.muted, fontSize: 13 },
    imageErrorBox: { padding: 24, alignItems: 'center', gap: 8 },

    pdfViewerBox: {
      alignItems: 'center',
      backgroundColor: colors.surfaceMuted,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 22,
      gap: 10,
    },
    pdfBigBadge: {
      width: 62,
      height: 62,
      borderRadius: 16,
      backgroundColor: colors.dangerSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pdfBigBadgeText: { color: colors.danger, fontSize: 17, fontWeight: '800', letterSpacing: 0.8 },
    pdfFilename: { color: colors.text, fontSize: 14.5, fontWeight: '700', textAlign: 'center' },
    pdfHint: { color: colors.muted, fontSize: 12.5, textAlign: 'center', lineHeight: 18 },

    actionBtnRow: { flexDirection: 'row', gap: 10 },
    primaryBtn: {
      backgroundColor: colors.primary,
      borderRadius: 13,
      paddingVertical: 13,
      paddingHorizontal: 14,
      alignItems: 'center',
      justifyContent: 'center',
    },
    primaryBtnText: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
    secondaryBtn: {
      backgroundColor: colors.accentSoft,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 13,
      paddingVertical: 13,
      paddingHorizontal: 14,
      alignItems: 'center',
      justifyContent: 'center',
    },
    secondaryBtnText: { color: colors.primary, fontSize: 14, fontWeight: '700' },
    fullWidthBtn: { width: '100%', marginTop: 4 },
    btnSpinnerRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },

    centerBox: { paddingVertical: 64, alignItems: 'center', gap: 12 },
    centerSubtitle: { color: colors.muted, fontSize: 14 },
    emptyCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 16,
      padding: 28,
      alignItems: 'center',
      gap: 8,
    },
    emptyIcon: { fontSize: 34 },
    emptyTitle: { color: colors.text, fontSize: 16.5, fontWeight: '700', textAlign: 'center' },
    emptySub: { color: colors.muted, fontSize: 13.5, textAlign: 'center', lineHeight: 20 },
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
    lightboxTitle: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
    lightboxSub: { color: '#94A3B8', fontSize: 12, marginTop: 2 },
    lightboxCloseBtn: {
      width: 38,
      height: 38,
      borderRadius: 19,
      backgroundColor: 'rgba(255,255,255,0.14)',
      alignItems: 'center',
      justifyContent: 'center',
    },
    lightboxCloseText: { color: '#FFFFFF', fontSize: 17, fontWeight: '700' },
    lightboxScroll: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 8 },
    lightboxFooter: {
      padding: 14,
      borderTopWidth: 1,
      borderTopColor: 'rgba(255,255,255,0.12)',
    },
    lightboxActionBtn: {
      backgroundColor: colors.primary,
      borderRadius: 12,
      paddingVertical: 13,
      alignItems: 'center',
    },
    lightboxActionText: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
  });
