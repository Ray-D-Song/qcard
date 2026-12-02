import React from 'react';
import { Platform } from 'react-native';
import './global.css';
import { SWRConfig } from 'swr';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { PortalProvider } from '@gorhom/portal';
import RootLayout from './src/components/layout';
import { OtaUpdatePromptModal, notifyStartupOtaResult } from './src/components/OtaUpdatePrompt';
import { hotUpdater } from './src/hotUpdater';
import { AuthProvider } from './src/hooks/useAuth';

function App() {
  return (
    <SafeAreaProvider
      style={{ flex: 1 }}
      initialMetrics={
        Platform.OS === 'web'
          ? undefined
          : {
              frame: { x: 0, y: 0, width: 390, height: 844 },
              insets: { top: 0, left: 0, right: 0, bottom: 0 },
            }
      }
    >
      <AuthProvider>
        <SWRConfig value={{ provider: () => new Map() }}>
          <GestureHandlerRootView style={{ flex: 1 }}>
            <PortalProvider>
              <RootLayout />
              <OtaUpdatePromptModal />
            </PortalProvider>
          </GestureHandlerRootView>
        </SWRConfig>
      </AuthProvider>
    </SafeAreaProvider>
  );
}

export default hotUpdater.wrap({
  updateStrategy: 'appVersion',
  onUpdateProcessCompleted: notifyStartupOtaResult,
})(App);
