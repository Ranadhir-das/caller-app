import React, { useEffect, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '@/context/AuthContext';
import { useAppStyles, useAppTheme, type AppColors } from '@/context/AppThemeContext';
import { getQuizResult, type QuizResultResponse } from '@/services/quizzes';

export default function QuizResultScreen() {
  const { quizId } = useLocalSearchParams<{ quizId: string }>();
  const numericQuizId = Number(quizId || 0);
  const { token } = useAuth();
  const { colors } = useAppTheme();
  const styles = useAppStyles(createStyles);

  const [data, setData] = useState<QuizResultResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'leaderboard' | 'answers'>('leaderboard');

  useEffect(() => {
    if (!token || !numericQuizId) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await getQuizResult(token, numericQuizId);
        if (!cancelled) {
          setData(res);
          if (!res.show_leaderboard_to_employees) {
            setTab('answers');
          }
        }
      } catch (err: any) {
        if (!cancelled) setError(err?.message || 'Could not load quiz result.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, numericQuizId]);

  if (loading) {
    return (
      <SafeAreaView style={styles.center}>
        <ActivityIndicator size="large" color={colors.accent} />
        <Text style={styles.muted}>Loading your result &amp; leaderboard...</Text>
      </SafeAreaView>
    );
  }

  if (error || !data) {
    return (
      <SafeAreaView style={styles.center}>
        <Text style={styles.title}>Result unavailable</Text>
        <Text style={styles.muted}>{error}</Text>
        <Pressable style={styles.primaryBtn} onPress={() => router.replace('/quizzes' as never)}>
          <Text style={styles.primaryBtnText}>Back to Quizzes</Text>
        </Pressable>
      </SafeAreaView>
    );
  }

  const att = data.attempt;

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <Pressable style={styles.backBtn} onPress={() => router.replace('/quizzes' as never)}>
          <Text style={styles.backText}>←</Text>
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={styles.eyebrow}>QUIZ RESULT</Text>
          <Text style={styles.title} numberOfLines={1}>
            {data.title}
          </Text>
        </View>
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        {/* Hero Score Card */}
        <View
          style={[
            styles.scoreCard,
            { borderColor: att.passed ? '#10B981' : '#EF4444' },
          ]}
        >
          <View style={styles.scoreTop}>
            <View>
              <Text style={[styles.passBadge, { color: att.passed ? '#10B981' : '#EF4444' }]}>
                {att.passed ? '✓ PASSED' : 'NEEDS IMPROVEMENT'}
              </Text>
              <Text style={styles.bigScore}>{att.score_percentage}%</Text>
              <Text style={styles.muted}>
                {att.score_points} / {att.max_points} pts · Pass {data.pass_percentage}%
              </Text>
            </View>
            {att.rank ? (
              <View style={styles.rankBox}>
                <Text style={styles.rankMedal}>
                  {att.rank === 1 ? '🥇' : att.rank === 2 ? '🥈' : att.rank === 3 ? '🥉' : '🏆'}
                </Text>
                <Text style={styles.rankNum}>#{att.rank}</Text>
                <Text style={styles.rankSub}>of {att.total_participants}</Text>
              </View>
            ) : null}
          </View>

          <View style={styles.metricsRow}>
            <View style={styles.metricTile}>
              <Text style={[styles.metricVal, { color: '#10B981' }]}>{att.correct_count}</Text>
              <Text style={styles.metricLbl}>Right</Text>
            </View>
            <View style={styles.metricTile}>
              <Text style={[styles.metricVal, { color: '#EF4444' }]}>{att.wrong_count}</Text>
              <Text style={styles.metricLbl}>Wrong</Text>
            </View>
            <View style={styles.metricTile}>
              <Text style={styles.metricVal}>{att.total_duration_display}</Text>
              <Text style={styles.metricLbl}>Total Time</Text>
            </View>
            <View style={styles.metricTile}>
              <Text style={styles.metricVal}>{att.avg_seconds_per_question}s</Text>
              <Text style={styles.metricLbl}>Avg / Q</Text>
            </View>
          </View>

          {att.proctoring_enabled ? (
            <View style={styles.proctorStrip}>
              <Text style={styles.proctorStripText}>
                🛡️ AI Integrity Score: {att.integrity_score}% ({att.proctor_status_display}) · Warnings: {att.warning_count}
              </Text>
            </View>
          ) : null}
        </View>

        {/* Tabs: Leaderboard vs Timing & Answers */}
        <View style={styles.tabRow}>
          {data.show_leaderboard_to_employees ? (
            <Pressable
              style={[styles.tabBtn, tab === 'leaderboard' && styles.tabBtnActive]}
              onPress={() => setTab('leaderboard')}
            >
              <Text style={[styles.tabText, tab === 'leaderboard' && styles.tabTextActive]}>
                🏆 Leaderboard ({data.leaderboard.length})
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            style={[styles.tabBtn, tab === 'answers' && styles.tabBtnActive]}
            onPress={() => setTab('answers')}
          >
            <Text style={[styles.tabText, tab === 'answers' && styles.tabTextActive]}>
              ⏱ Question Timing ({data.questions.length})
            </Text>
          </Pressable>
        </View>

        {tab === 'leaderboard' && data.show_leaderboard_to_employees ? (
          <View style={styles.listCard}>
            {data.leaderboard.map(entry => (
              <View
                key={`${entry.rank}-${entry.employee_id}`}
                style={[styles.lbRow, entry.is_me && styles.lbRowMe]}
              >
                <Text style={styles.lbRank}>
                  {entry.rank === 1
                    ? '🥇'
                    : entry.rank === 2
                      ? '🥈'
                      : entry.rank === 3
                        ? '🥉'
                        : `#${entry.rank}`}
                </Text>
                <View style={{ flex: 1 }}>
                  <Text style={styles.lbName}>
                    {entry.employee_name}
                    {entry.is_me ? ' (You)' : ''}
                  </Text>
                  <Text style={styles.lbSub}>
                    {entry.employee_role} · {entry.correct_count}/{entry.total_questions} right · ⏱{' '}
                    {entry.total_duration_display}
                  </Text>
                </View>
                <Text style={styles.lbScore}>{entry.score_percentage}%</Text>
              </View>
            ))}
          </View>
        ) : (
          <View style={{ gap: 10 }}>
            {!data.reveal_answers_after_submit ? (
              <View style={styles.infoNote}>
                <Text style={styles.infoNoteText}>
                  🔒 Correct answer key is hidden by Admin for this quiz. Your selections and per-question timing are shown below.
                </Text>
              </View>
            ) : null}
            {data.questions.map(q => (
              <View key={q.id} style={styles.qRowCard}>
                <View style={styles.qRowTop}>
                  <Text style={styles.qNum}>Q{q.number}</Text>
                  <Text style={styles.qTime}>⏱ {q.duration_display}</Text>
                  {q.is_correct !== null ? (
                    <Text
                      style={[
                        styles.qStatus,
                        { color: q.is_correct ? '#10B981' : '#EF4444' },
                      ]}
                    >
                      {q.is_correct ? '✓ Right' : '✕ Wrong'}
                    </Text>
                  ) : null}
                </View>
                <Text style={styles.qBody}>{q.question_text}</Text>
                <Text style={styles.qChoice}>
                  Your answer:{' '}
                  <Text style={{ fontWeight: '800', color: colors.text }}>
                    {q.selected_option ? `${q.selected_option}. ${q.selected_text}` : 'Skipped'}
                  </Text>
                </Text>
                {data.reveal_answers_after_submit && q.correct_option ? (
                  <Text style={[styles.qChoice, { color: '#10B981' }]}>
                    Correct answer: {q.correct_option}. {q.correct_text}
                  </Text>
                ) : null}
                {data.reveal_answers_after_submit && q.explanation ? (
                  <Text style={styles.qExpl}>{q.explanation}</Text>
                ) : null}
              </View>
            ))}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.background },
    center: {
      flex: 1,
      backgroundColor: colors.background,
      alignItems: 'center',
      justifyContent: 'center',
      padding: 24,
      gap: 12,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: 18,
      paddingVertical: 10,
    },
    backBtn: {
      width: 38,
      height: 38,
      borderRadius: 11,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    backText: { color: colors.text, fontSize: 18, fontWeight: '700' },
    eyebrow: { color: colors.accent, fontSize: 11, fontWeight: '800', letterSpacing: 1.4 },
    title: { color: colors.text, fontSize: 19, fontWeight: '800' },
    muted: { color: colors.muted, fontSize: 13 },
    content: { padding: 18, paddingBottom: 44, gap: 14 },
    scoreCard: {
      backgroundColor: colors.surface,
      borderWidth: 1.5,
      borderRadius: 20,
      padding: 18,
      gap: 14,
    },
    scoreTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    passBadge: { fontSize: 12, fontWeight: '800', letterSpacing: 1 },
    bigScore: { color: colors.text, fontSize: 38, fontWeight: '900', marginTop: 2 },
    rankBox: {
      alignItems: 'center',
      backgroundColor: colors.surfaceMuted,
      paddingHorizontal: 16,
      paddingVertical: 10,
      borderRadius: 14,
    },
    rankMedal: { fontSize: 22 },
    rankNum: { color: colors.text, fontSize: 18, fontWeight: '900' },
    rankSub: { color: colors.muted, fontSize: 11, fontWeight: '600' },
    metricsRow: { flexDirection: 'row', gap: 8 },
    metricTile: {
      flex: 1,
      backgroundColor: colors.surfaceMuted,
      borderRadius: 12,
      paddingVertical: 10,
      paddingHorizontal: 6,
      alignItems: 'center',
    },
    metricVal: { color: colors.text, fontSize: 15, fontWeight: '800' },
    metricLbl: { color: colors.muted, fontSize: 10, fontWeight: '700', marginTop: 2 },
    proctorStrip: {
      backgroundColor: 'rgba(139, 92, 246, 0.14)',
      borderRadius: 10,
      padding: 10,
    },
    proctorStripText: { color: colors.text, fontSize: 12, fontWeight: '700', textAlign: 'center' },
    tabRow: {
      flexDirection: 'row',
      padding: 4,
      borderRadius: 13,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      gap: 4,
    },
    tabBtn: { flex: 1, paddingVertical: 10, borderRadius: 10, alignItems: 'center' },
    tabBtnActive: { backgroundColor: colors.accent },
    tabText: { color: colors.muted, fontSize: 13, fontWeight: '700' },
    tabTextActive: { color: '#FFFFFF' },
    listCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 16,
      overflow: 'hidden',
    },
    lbRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: 15,
      paddingVertical: 13,
      borderTopWidth: 1,
      borderTopColor: colors.border,
    },
    lbRowMe: { backgroundColor: colors.accentSoft },
    lbRank: { width: 32, textAlign: 'center', fontSize: 16, fontWeight: '800', color: colors.text },
    lbName: { color: colors.text, fontSize: 14, fontWeight: '700' },
    lbSub: { color: colors.muted, fontSize: 12, marginTop: 2 },
    lbScore: { color: colors.accent, fontSize: 16, fontWeight: '800' },
    infoNote: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      padding: 12,
    },
    infoNoteText: { color: colors.muted, fontSize: 12, lineHeight: 18 },
    qRowCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 14,
      padding: 14,
      gap: 6,
    },
    qRowTop: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    qNum: { color: colors.accent, fontSize: 12, fontWeight: '800' },
    qTime: { color: colors.muted, fontSize: 12, fontWeight: '700', marginRight: 'auto' },
    qStatus: { fontSize: 12, fontWeight: '800' },
    qBody: { color: colors.text, fontSize: 14, fontWeight: '700', lineHeight: 20 },
    qChoice: { color: colors.muted, fontSize: 13 },
    qExpl: { color: colors.muted, fontSize: 12, fontStyle: 'italic', marginTop: 2 },
    primaryBtn: {
      backgroundColor: colors.accent,
      paddingHorizontal: 22,
      paddingVertical: 12,
      borderRadius: 12,
    },
    primaryBtnText: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
  });
