import { ArrowRight, BookOpen, BrainCircuit, FileText, Layers, Plus, Trash2 } from 'lucide-react'
import * as React from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input, Textarea } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { type ProjectSummary, api } from '@/lib/api'
import { getCached, invalidateCached, setCached } from '@/lib/cache'
import { useRouter } from '@/lib/router'

export function ProjectsPage({ onDueCountChange }: { onDueCountChange?: () => void }) {
  const { navigate } = useRouter()
  const initialProjects = getCached<ProjectSummary[]>('projects')
  const [projects, setProjects] = React.useState<ProjectSummary[]>(() => initialProjects ?? [])
  const [loading, setLoading] = React.useState(() => initialProjects === undefined)
  const [open, setOpen] = React.useState(false)
  const [title, setTitle] = React.useState('')
  const [description, setDescription] = React.useState('')
  const [creating, setCreating] = React.useState(false)
  const [error, setError] = React.useState('')

  const load = React.useCallback(async () => {
    try {
      const res = await api.listProjects()
      setProjects(res.projects)
      setCached('projects', res.projects)
      onDueCountChange?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败')
    } finally {
      setLoading(false)
    }
  }, [onDueCountChange])

  React.useEffect(() => {
    void load()
  }, [load])

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!title.trim()) return
    setCreating(true)
    setError('')
    try {
      const res = await api.createProject({ title, description })
      invalidateCached('projects')
      setOpen(false)
      setTitle('')
      setDescription('')
      navigate(`/projects/${res.project.id}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建失败')
    } finally {
      setCreating(false)
    }
  }

  const handleDelete = async (e: React.MouseEvent, projectId: string, projectTitle: string) => {
    e.stopPropagation()
    if (!window.confirm(`确定删除项目「${projectTitle}」及其全部资料和卡片吗？`)) return
    await api.deleteProject(projectId)
    invalidateCached('projects')
    invalidateCached(`project:${projectId}`)
    void load()
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">知识库项目</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            上传学习资料 → 摸底构建记忆档案 → 生成专属 Anki 卡 → 持续做题校准
          </p>
        </div>

        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button className="w-full sm:w-auto">
              <Plus className="h-4 w-4" /> 新建项目
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>创建学习项目</DialogTitle>
            </DialogHeader>
            <form onSubmit={handleCreate} className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-sm font-medium">项目名称</label>
                <Input
                  required
                  placeholder="例如：分布式系统核心原理 / 医学免疫学"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">项目说明（可选）</label>
                <Textarea
                  placeholder="记录学习目标、考试范围或重点章节..."
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>
              {error && <div className="text-sm text-red-600">{error}</div>}
              <Button type="submit" className="w-full" disabled={creating}>
                {creating ? '创建中...' : '创建并进入'}
              </Button>
            </form>
          </DialogContent>
        </Dialog>
      </div>

      {loading ? (
        <div className="grid gap-4 sm:grid-cols-2" aria-hidden="true">
          {[1, 2].map((i) => (
            <Card key={i} className="p-5 space-y-4">
              <div className="space-y-2">
                <Skeleton className="h-5 w-40" />
                <Skeleton className="h-3.5 w-full" />
              </div>
              <div className="flex gap-2">
                <Skeleton className="h-5 w-20 rounded-full" />
                <Skeleton className="h-5 w-20 rounded-full" />
              </div>
              <div className="space-y-2 pt-1">
                <div className="flex justify-between">
                  <Skeleton className="h-3 w-24" />
                  <Skeleton className="h-3 w-14" />
                </div>
                <Skeleton className="h-2.5 w-full rounded-full" />
              </div>
            </Card>
          ))}
        </div>
      ) : projects.length === 0 ? (
        <Card className="border-dashed">
          <CardContent className="py-12 text-center space-y-3">
            <div className="mx-auto h-12 w-12 rounded-2xl bg-primary/10 text-primary flex items-center justify-center">
              <BookOpen className="h-6 w-6" />
            </div>
            <div className="font-semibold text-base">还没有任何知识库项目</div>
            <p className="text-sm text-muted-foreground max-w-md mx-auto">
              点击上方「新建项目」，上传 Markdown、Word (.docx) 或 PDF 资料，让 AI 为你量身定制摸底测试与 Anki 记忆卡。
            </p>
            <Button onClick={() => setOpen(true)}>
              <Plus className="h-4 w-4" /> 创建第一个项目
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {projects.map((project) => (
            <Card
              key={project.id}
              onClick={() => navigate(`/projects/${project.id}`)}
              className="hover:border-primary/40 hover:shadow-md transition-all cursor-pointer group"
            >
              <CardHeader className="pb-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <CardTitle className="truncate group-hover:text-primary transition-colors">
                      {project.title}
                    </CardTitle>
                    <CardDescription className="line-clamp-2 mt-1">
                      {project.description || '暂无项目描述'}
                    </CardDescription>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => void handleDelete(e, project.id, project.title)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
                    title="删除项目"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </CardHeader>

              <CardContent className="space-y-4">
                <div className="flex flex-wrap gap-2">
                  <Badge variant="secondary" className="gap-1">
                    <FileText className="h-3 w-3" /> {project.documentCount} 份资料
                  </Badge>
                  <Badge variant="secondary" className="gap-1">
                    <Layers className="h-3 w-3" /> {project.cardCount} 张卡片
                  </Badge>
                  {project.dueCount > 0 && (
                    <Badge variant="warning" className="gap-1">
                      待复习 {project.dueCount}
                    </Badge>
                  )}
                </div>

                {project.memoryProfile ? (
                  <div className="space-y-2">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-muted-foreground flex items-center gap-1">
                          <BrainCircuit className="h-3.5 w-3.5 text-primary" />
                          记忆档案 v{project.memoryProfile.version}
                        </span>
                        <span className="font-semibold text-foreground">
                          掌握度 {Math.round(project.memoryProfile.overallMastery)}%
                        </span>
                      </div>
                      <Progress value={project.memoryProfile.overallMastery} />
                    </div>
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                        <span>摸底覆盖进度</span>
                        <span className="font-medium text-indigo-700">
                          {Math.round(project.memoryProfile.diagnosticCoverage ?? 0)}%
                        </span>
                      </div>
                      <Progress
                        value={project.memoryProfile.diagnosticCoverage ?? 0}
                        className="h-1.5 bg-indigo-100"
                        indicatorClassName="bg-indigo-600"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between text-xs text-amber-700 bg-amber-50 rounded-lg px-3 py-2">
                    <span>尚未建立记忆档案（需完成摸底测验）</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </div>
                )}

                <div
                  className="border-t pt-3 flex flex-wrap items-center justify-between gap-2"
                  onClick={(e) => e.stopPropagation()}
                >
                  {project.dueCount > 0 ? (
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => navigate(`/review?projectId=${project.id}`)}
                    >
                      <Layers className="h-3.5 w-3.5" /> 复习卡片 ({project.dueCount})
                    </Button>
                  ) : project.cardCount > 0 ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => navigate(`/review?projectId=${project.id}&scope=all`)}
                    >
                      <Layers className="h-3.5 w-3.5" /> 练习卡片 ({project.cardCount})
                    </Button>
                  ) : (
                    <span className="text-[11px] text-muted-foreground">暂无 Anki 卡片</span>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant={project.dueCount > 0 ? 'outline' : 'secondary'}
                    onClick={() => navigate(`/projects/${project.id}`)}
                  >
                    进入学习 <ArrowRight className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  )
}
