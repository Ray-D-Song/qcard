import type { LinkingOptions, NavigatorScreenParams } from '@react-navigation/native';

export type MainTabParamList = {
  Projects: undefined;
  Review: { projectId?: string; scope?: 'due' | 'all' | 'mixed' } | undefined;
  Settings: undefined;
  Admin: undefined;
};

export type RootStackParamList = {
  MainTabs: NavigatorScreenParams<MainTabParamList> | undefined;
  ProjectDetail: {
    projectId: string;
    tab?: 'profile' | 'docs' | 'quiz' | 'cards' | 'chats';
  };
  QuizRunner: {
    projectId: string;
    sessionId: string;
    questionId?: string;
  };
};

export const WEB_LINKING: LinkingOptions<RootStackParamList> = {
  prefixes: ['/'],
  config: {
    screens: {
      MainTabs: {
        screens: {
          Projects: '',
          Review: 'review',
          Settings: 'settings',
          Admin: 'admin',
        },
      },
      ProjectDetail: 'projects/:projectId',
      QuizRunner: 'projects/:projectId/quiz/:sessionId',
    },
  },
};
