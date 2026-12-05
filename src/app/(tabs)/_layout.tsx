import { Redirect, Tabs } from 'expo-router';
import { useAuth } from '@/context/AuthContext';
import { CallerTabBar } from '@/components/CallerTabBar';
import { isCallerCapable } from '@/services/capabilities';

export default function TabsLayout() {
  const { user } = useAuth();
  if (user && !isCallerCapable(user)) return <Redirect href={'/employee' as never} />;

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarStyle: {
          position: 'absolute',
          backgroundColor: 'transparent',
          borderTopWidth: 0,
          elevation: 0,
        },
      }}
      tabBar={props => <CallerTabBar {...props} />}
    >
      <Tabs.Screen name="index" options={{ title: 'Home' }} />
      <Tabs.Screen name="leads" options={{ title: 'Leads' }} />
      <Tabs.Screen name="enquiries" options={{ title: 'Enquiries' }} />
      <Tabs.Screen name="history" options={{ title: 'History' }} />
      <Tabs.Screen name="more" options={{ title: 'More' }} />
    </Tabs>
  );
}
