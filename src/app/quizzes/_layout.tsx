import { Stack } from 'expo-router';

export default function QuizzesLayout() {
  return (
    <Stack screenOptions={{ headerShown: false, animation: 'slide_from_right' }}>
      <Stack.Screen name="index" />
      <Stack.Screen name="take" options={{ gestureEnabled: false }} />
      <Stack.Screen name="result" />
    </Stack>
  );
}
