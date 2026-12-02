import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowRight,
  BookOpen,
  BrainCircuit,
  FileText,
  Layers,
  Play,
  Plus,
  Trash2,
} from 'lucide-react-native';
import { DiagnosticCoverageBar } from '~/components/DiagnosticCoverageBar';
import { Badge } from '~/components/ui/badge';
import { Button } from '~/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '~/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '~/components/ui/dialog';
import { Input } from '~/components/ui/input';
import { Progress } from '~/components/ui/progress';
import { Skeleton } from '~/components/ui/skeleton';
import { Text } from '~/components/ui/text';
import { Textarea } from '~/components/ui/textarea';
import { useColorScheme } from '~/hooks/useColorScheme';
import { useDueCount } from '~/hooks/useDueCount';
import { api, type ProjectSummary } from '~/lib/api';
import { getCached, invalidateCached, setCached } from '~/lib/cache';
import type { RootStackParamList } from '~/lib/navigation';
import { cn } from '~/lib/utils';

export function ProjectsPage() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { isDarkColorScheme } = useColorScheme();
  const iconFg = isDarkColorScheme ? '#f8fafc' : '#0f172a';
  const { refreshDueCount } = useDueCount();

  const initialProjects = getCached<ProjectSummary[]>('projects');
  const [projects, setProjects] = useState<ProjectSummary[]>(() => initialProjects ?? []);
  const [loading, setLoading] = useState(() => initialProjects === undefined);
  const [refreshing, setRefreshing] = useState(false);

  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await api.listProjects();
      setProjects(res.projects);
      setCached('projects', res.projects);
      void refreshDueCount();
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [refreshDueCount]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async () => {
    if (!title.trim()) {
      setError('请输入项目名称');
      return;
    }
    setCreating(true);
    setError('');
    try {
      const res = await api.createProject({ title: title.trim(), description: description.trim() });
      invalidateCached('projects');
      setOpen(false);
      setTitle('');
      setDescription('');
      navigation.navigate('ProjectDetail', { projectId: res.project.id });
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建失败');
    } finally {
      setCreating(false);
    }
  };

  const confirmDelete = (projectId: string, projectTitle: string) => {
    const perform = async () => {
      await api.deleteProject(projectId);
      invalidateCached('projects');
      invalidateCached(`project:${projectId}`);
      void load();
    };

    if (Platform.OS === 'web') {
      if (window.confirm(`确定删除项目「${projectTitle}」及其全部资料和卡片吗？`)) {
        void perform();
      }
      return;
    }

    Alert.alert('删除项目', `确定删除项目「${projectTitle}」及其全部资料和卡片吗？`, [
      { text: '取消', style: 'cancel' },
      { text: '删除', style: 'destructive', onPress: () => void perform() },
    ]);
  };

  const isTwoCol = width >= 680;

  return (
    <ScrollView
      className="flex-1 bg-background"
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            setRefreshing(true);
            void load();
          }}
        />
      }
      contentContainerStyle={{
        paddingTop: Platform.OS === 'web' ? 24 : Math.max(insets.top + 12, 20),
        paddingBottom: 32,
        paddingHorizontal: 16,
      }}
    >
      <View className="w-full max-w-6xl self-center gap-6">
        <View className="flex-row flex-wrap items-center justify-between gap-3">
          <Text className="text-2xl font-bold text-foreground tracking-tight">知识库项目</Text>

          <Button onPress={() => setOpen(true)}>
            <View className="flex-row items-center gap-1.5">
              <Plus size={16} color="#ffffff" />
              <Text className="text-sm font-semibold text-primary-foreground">新建项目</Text>
            </View>
          </Button>
        </View>

        {loading ? (
          <View className={cn('gap-4', isTwoCol && 'flex-row flex-wrap')}>
            {[1, 2].map((i) => (
              <Card key={i} className={cn('p-5 gap-4', isTwoCol && 'flex-1 min-w-[300px]')}>
                <Skeleton className="h-5 w-40" />
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-3 w-28" />
                <Skeleton className="h-2.5 w-full rounded-full" />
              </Card>
            ))}
          </View>
        ) : projects.length === 0 ? (
          <Card className="border-dashed">
            <CardContent className="py-12 items-center gap-3">
              <View className="h-12 w-12 rounded-2xl bg-primary/10 items-center justify-center">
                <BookOpen size={24} color="#0284c7" />
              </View>
              <Text className="font-semibold text-base text-foreground">还没有任何知识库项目</Text>
              <Text className="text-sm text-muted-foreground text-center max-w-md">
                点击右上角「新建项目」，导入资料后即可开始测验与卡片复习。
              </Text>
              <Button onPress={() => setOpen(true)}>
                <View className="flex-row items-center gap-1.5">
                  <Plus size={16} color="#ffffff" />
                  <Text className="text-sm font-semibold text-primary-foreground">创建第一个项目</Text>
                </View>
              </Button>
            </CardContent>
          </Card>
        ) : (
          <View className={cn('gap-4', isTwoCol && 'flex-row flex-wrap')}>
            {projects.map((project) => (
              <Card
                key={project.id}
                className={cn(isTwoCol ? 'w-[48.8%]' : 'w-full')}
              >
                <Pressable
                  className="flex-1"
                  onPress={() => navigation.navigate('ProjectDetail', { projectId: project.id })}
                >
                  <CardHeader className="pb-3">
                    <View className="flex-row items-start justify-between gap-2">
                      <View className="flex-1 min-w-0">
                        <CardTitle numberOfLines={1}>{project.title}</CardTitle>
                        <CardDescription numberOfLines={2} className="mt-1">
                          {project.description || '暂无项目描述'}
                        </CardDescription>
                      </View>
                      <Pressable
                        onPress={() => confirmDelete(project.id, project.title)}
                        className="p-2 rounded-lg active:bg-red-50 dark:active:bg-red-950/40"
                        accessibilityLabel="删除项目"
                      >
                        <Trash2 size={16} color="#94a3b8" />
                      </Pressable>
                    </View>
                  </CardHeader>

                  <CardContent className="flex-1 justify-between gap-4">
                    <View className="gap-4">
                      <View className="flex-row flex-wrap gap-2">
                        <Badge variant="secondary">
                          <View className="flex-row items-center gap-1">
                            <FileText size={12} color="#64748b" />
                            <Text className="text-xs font-medium text-secondary-foreground">
                              {project.documentCount} 份资料
                            </Text>
                          </View>
                        </Badge>
                        <Badge variant="secondary">
                          <View className="flex-row items-center gap-1">
                            <Layers size={12} color="#64748b" />
                            <Text className="text-xs font-medium text-secondary-foreground">
                              {project.cardCount} 张卡片
                            </Text>
                          </View>
                        </Badge>
                        {project.dueCount > 0 && (
                          <Badge variant="warning">{`待复习 ${project.dueCount}`}</Badge>
                        )}
                      </View>

                      {project.memoryProfile ? (
                        <View className="gap-2.5">
                          <View className="gap-1">
                            <View className="flex-row justify-between items-center">
                              <Text className="text-xs text-muted-foreground">知识掌握度</Text>
                              <Text className="text-xs font-semibold text-primary">
                                {project.memoryProfile.overallMastery}%
                              </Text>
                            </View>
                            <Progress value={project.memoryProfile.overallMastery} />
                          </View>
                          <DiagnosticCoverageBar
                            compact
                            coverage={project.memoryProfile.diagnosticCoverage}
                          />
                        </View>
                      ) : (
                        <View className="rounded-xl bg-secondary/55 px-3 py-2.5 flex-row items-center gap-2">
                          <BrainCircuit size={15} color="#0284c7" />
                          <Text className="text-xs text-muted-foreground flex-1">
                            待摸底：上传资料后即可生成记忆档案
                          </Text>
                        </View>
                      )}
                    </View>

                    <View className="flex-row items-center justify-between gap-2 pt-2 border-t border-border">
                      {project.cardCount > 0 ? (
                        <Button
                          size="sm"
                          variant={project.dueCount > 0 ? 'default' : 'outline'}
                          onPress={() =>
                            navigation.navigate('MainTabs', {
                              screen: 'Review',
                              params: {
                                projectId: project.id,
                                scope: project.dueCount > 0 ? 'due' : 'all',
                              },
                            })
                          }
                        >
                          <View className="flex-row items-center gap-1">
                            <Play
                              size={12}
                              color={project.dueCount > 0 ? '#ffffff' : iconFg}
                            />
                            <Text
                              className={cn(
                                'text-xs font-medium',
                                project.dueCount > 0
                                  ? 'text-primary-foreground'
                                  : 'text-foreground'
                              )}
                            >
                              {project.dueCount > 0
                                ? `学习 Anki (${project.dueCount})`
                                : '自由复习 Anki'}
                            </Text>
                          </View>
                        </Button>
                      ) : (
                        <Text className="text-xs text-muted-foreground">
                          更新于 {new Date(project.updatedAt).toLocaleDateString('zh-CN')}
                        </Text>
                      )}

                      <View className="flex-row items-center gap-1">
                        <Text className="text-xs font-medium text-primary">进入项目</Text>
                        <ArrowRight size={14} color="#0284c7" />
                      </View>
                    </View>
                  </CardContent>
                </Pressable>
              </Card>
            ))}
          </View>
        )}
      </View>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>创建学习项目</DialogTitle>
          </DialogHeader>
          <View className="gap-4">
            <View className="gap-1.5">
              <Text className="text-sm font-medium text-foreground">项目名称</Text>
              <Input
                placeholder="例如：分布式系统核心原理 / 医学免疫学"
                value={title}
                onChangeText={setTitle}
              />
            </View>
            <View className="gap-1.5">
              <Text className="text-sm font-medium text-foreground">项目说明（可选）</Text>
              <Textarea
                placeholder="记录学习目标、考试范围或重点章节..."
                value={description}
                onChangeText={setDescription}
              />
            </View>
            {Boolean(error) && <Text className="text-sm text-destructive">{error}</Text>}
            <Button disabled={creating} onPress={() => void handleCreate()}>
              {creating ? '创建中...' : '创建并进入'}
            </Button>
          </View>
        </DialogContent>
      </Dialog>
    </ScrollView>
  );
}
