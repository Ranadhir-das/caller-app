import React, { useCallback, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '@/context/AuthContext';
import { useAppStyles, useAppTheme, type AppColors } from '@/context/AppThemeContext';
import { getAssignedQuizzes, type QuizSummary } from '@/services/quizzes';

export default function QuizzesListScreen() {
  const { token } = useAuth();
  const { colors } = useAppTheme();
  const styles = useAppStyles(createStyles);

  const [quizzes, setQuizzes] = useState<QuizSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'pending' | 'completed'>('pending');

  const loadQuizzes = useCallback(
    async (isRefresh = false) => {
      if (!token) return;
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await getAssignedQuizzes(token);
        setQuizzes(res.quizzes || []);
      } catch (err: any) {
        setError(err?.message || 'Could not load quizzes.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [token],
  );

  useFocusEffect(
    useCallback(() => {
      void loadQuizzes(false);
    }, [loadQuizzes]),
  );

  const pendingList = quizzes.filter(
    q => q.assignment_status === 'ASSIGNED' || q.assignment_status === 'IN_PROGRESS',
  );
  const completedList = quizzes.filter(
    q => q.assignment_status === 'COMPLETED' || q.assignment_status === 'AUTO_SUBMITTED',
  );
  const visible = tab === 'pending' ? pendingList : completedList;

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Go back"
          style={styles.backBtn}
          onPress={() => router.back()}
        >
          <Text style={styles.backText}>←</Text>
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={styles.eyebrow}>KNOWLEDGE &amp; SKILLS</Text>
          <Text style={styles.title}>Employee Quizzes</Text>
        </View>
      </View>

      <View style={styles.tabRow}>
        <Pressable
          style={[styles.tabBtn, tab === 'pending' && styles.tabBtnActive]}
          onPress={() => setTab('pending')}
        >
          <Text style={[styles.tabText, tab === 'pending' && styles.tabTextActive]}>
            Pending ({pendingList.length})
          </Text>
        </Pressable>
        <Pressable
          style={[styles.tabBtn, tab === 'completed' && styles.tabBtnActive]}
          onPress={() => setTab('completed')}
        >
          <Text style={[styles.tabText, tab === 'completed' && styles.tabTextActive]}>
            Completed ({completedList.length})
          </Text>
        </Pressable>
      </View>

      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => loadQuizzes(true)}
            tintColor={colors.accent}
          />
        }
      >
        {loading && !refreshing ? (
          <View style={styles.centerBox}>
            <ActivityIndicator size="large" color={colors.accent} />
            <Text style={styles.mutedText}>Loading assigned quizzes...</Text>
          </View>
        ) : error ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyTitle}>Unable to load quizzes</Text>
            <Text style={styles.mutedText}>{error}</Text>
            <Pressable style={styles.primaryBtn} onPress={() => loadQuizzes(false)}>
              <Text style={styles.primaryBtnText}>Retry</Text>
            </Pressable>
          </View>
        ) : visible.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={{ fontSize: 36 }}>{tab === 'pending' ? '🎉' : '📊'}</Text>
            <Text style={styles.emptyTitle}>
              {tab === 'pending' ? 'No pending quizzes' : 'No completed quizzes yet'}
            </Text>
            <Text style={styles.mutedText}>
              {tab === 'pending'
                ? 'You are all caught up! New quizzes assigned by your admin will show up here.'
                : 'Completed quizzes, scores, timings, and leaderboards appear here.'}
            </Text>
          </View>
        ) : (
          visible.map(quiz => {
            const isDone =
              quiz.assignment_status === 'COMPLETED' ||
              quiz.assignment_status === 'AUTO_SUBMITTED';
            const att = quiz.attempt;
            return (
              <Pressable
                key={quiz.id}
                accessibilityRole="button"
                style={({ pressed }) => [styles.quizCard, pressed && styles.quizCardPressed]}
                onPress={() =>
                  router.push({
                    pathname: isDone ? '/quizzes/result' : '/quizzes/take',
                    params: { quizId: String(quiz.id) },
                  } as never)
                }
              >
                <View style={styles.badgeRow}>
                  <View
                    style={[
                      styles.pill,
                      quiz.camera_proctoring_enabled ? styles.pillProctor : styles.pillStandard,
                    ]}
                  >
                    <Text
                      style={[
                        styles.pillText,
                        quiz.camera_proctoring_enabled
                          ? styles.pillProctorText
                          : styles.pillStandardText,
                      ]}
                    >
                      {quiz.camera_proctoring_enabled ? '📷 AI Camera Exam' : '📝 Standard Quiz'}
                    </Text>
                  </View>

                  <View
                    style={[
                      styles.pill,
                      isDone
                        ? att?.passed
                          ? styles.pillPass
                          : styles.pillFail
                        : quiz.assignment_status === 'IN_PROGRESS'
                          ? styles.pillProgress
                          : styles.pillPending,
                    ]}
                  >
                    <Text style={styles.pillStatusText}>
                      {isDone
                        ? att?.passed
                          ? `✓ Passed · ${att.score_percentage}%`
                          : `${att?.score_percentage ?? 0}%`
                        : quiz.assignment_status === 'IN_PROGRESS'
                          ? 'In Progress'
                          : 'New'}
                    </Text>
                  </View>
                </View>

                <Text style={styles.quizTitle}>{quiz.title}</Text>
                {quiz.description ? (
                  <Text style={styles.quizDesc} numberOfLines={2}>
                    {quiz.description}
                  </Text>
                ) : null}

                <View style={styles.metaRow}>
                  <Text style={styles.metaText}>📋 {quiz.question_count} Questions</Text>
                  <Text style={styles.metaText}>🎯 Pass {quiz.pass_percentage}%</Text>
                  {isDone && att ? (
                    <Text style={styles.metaText}>⏱ {att.total_duration_display}</Text>
                  ) : null}
                  {isDone && att?.rank ? (
                    <Text style={styles.metaRank}>🏆 Rank #{att.rank}</Text>
                  ) : null}
                </View>

                <View style={styles.cardFooter}>
                  <Text style={styles.ctaText}>
                    {isDone
                      ? 'View Score & Leaderboard →'
                      : quiz.assignment_status === 'IN_PROGRESS'
                        ? 'Resume Quiz →'
                        : 'Start Quiz →'}
                  </Text>
                </View>
              </Pressable>
            );
          })
        )}
      </ScrollView>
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
      paddingHorizontal: 18,
      paddingTop: 10,
      paddingBottom: 12,
    },
    backBtn: {
      width: 40,
      height: 40,
      borderRadius: 12,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    backText: { color: colors.text, fontSize: 18, fontWeight: '700' },
    eyebrow: {
      color: colors.accent,
      fontSize: 11,
      fontWeight: '800',
      letterSpacing: 1.4,
    },
    title: { color: colors.text, fontSize: 22, fontWeight: '800', marginTop: 1 },
    tabRow: {
      flexDirection: 'row',
      marginHorizontal: 18,
      marginBottom: 12,
      padding: 4,
      borderRadius: 13,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      gap: 4,
    },
    tabBtn: {
      flex: 1,
      paddingVertical: 10,
      borderRadius: 10,
      alignItems: 'center',
    },
    tabBtnActive: { backgroundColor: colors.accent },
    tabText: { color: colors.muted, fontSize: 13, fontWeight: '700' },
    tabTextActive: { color: '#FFFFFF' },
    content: { paddingHorizontal: 18, paddingBottom: 40, gap: 12 },
    centerBox: { paddingVertical: 60, alignItems: 'center', gap: 12 },
    emptyCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 18,
      padding: 28,
      alignItems: 'center',
      gap: 8,
      marginTop: 12,
    },
    emptyTitle: { color: colors.text, fontSize: 17, fontWeight: '700' },
    mutedText: { color: colors.muted, fontSize: 13, textAlign: 'center', lineHeight: 19 },
    quizCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 18,
      padding: 16,
      gap: 10,
    },
    quizCardPressed: { backgroundColor: colors.surfaceMuted },
    badgeRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
      flexWrap: 'wrap',
    },
    pill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
    pillProctor: { backgroundColor: 'rgba(139, 92, 246, 0.16)' },
    pillProctorText: { color: '#A78BFA', fontSize: 11, fontWeight: '800' },
    pillStandard: { backgroundColor: colors.surfaceMuted },
    pillStandardText: { color: colors.muted, fontSize: 11, fontWeight: '700' },
    pillText: { fontSize: 11, fontWeight: '700' },
    pillPending: { backgroundColor: 'rgba(79, 70, 229, 0.16)' },
    pillProgress: { backgroundColor: 'rgba(245, 158, 11, 0.18)' },
    pillPass: { backgroundColor: 'rgba(16, 185, 129, 0.18)' },
    pillFail: { backgroundColor: 'rgba(239, 68, 68, 0.18)' },
    pillStatusText: { color: colors.text, fontSize: 11, fontWeight: '800' },
    quizTitle: { color: colors.text, fontSize: 17, fontWeight: '800', lineHeight: 23 },
    quizDesc: { color: colors.muted, fontSize: 13, lineHeight: 19 },
    metaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 2 },
    metaText: { color: colors.muted, fontSize: 12, fontWeight: '600' },
    metaRank: { color: '#F59E0B', fontSize: 12, fontWeight: '800' },
    cardFooter: {
      borderTopWidth: 1,
      borderTopColor: colors.border,
      paddingTop: 10,
      alignItems: 'flex-end',
    },
    ctaText: { color: colors.accent, fontSize: 13, fontWeight: '800' },
    primaryBtn: {
      marginTop: 8,
      backgroundColor: colors.accent,
      paddingHorizontal: 20,
      paddingVertical: 11,
      borderRadius: 12,
    },
    primaryBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14 },
  });
