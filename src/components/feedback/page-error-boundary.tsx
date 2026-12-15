import { Component, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty"

type PageErrorBoundaryProps = {
  children: ReactNode
  title?: string
  description?: string
  actionLabel?: string
  onError?: (error: Error) => void
}

type PageErrorBoundaryState = {
  error: Error | null
}

/** 只重建出错的展示子树；会话、草稿和原请求 owner 应放在边界上方。 */
export class PageErrorBoundary extends Component<
  PageErrorBoundaryProps,
  PageErrorBoundaryState
> {
  state: PageErrorBoundaryState = { error: null }
  static getDerivedStateFromError(error: Error): PageErrorBoundaryState {
    return { error }
  }
  componentDidCatch(error: Error) {
    this.props.onError?.(error)
  }
  render() {
    if (this.state.error) {
      const detail = this.state.error.message.trim()
      return (
        <Empty role="alert" className="p-6">
          <EmptyHeader>
            <EmptyTitle>{this.props.title ?? "当前页面未能显示"}</EmptyTitle>
            <EmptyDescription>
              {this.props.description ?? "已保存的内容和原操作记录保留。"}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            {detail ? (
              <p className="max-w-md rounded-md bg-muted/60 px-3 py-2 font-mono text-xs break-words text-muted-foreground">
                {detail}
              </p>
            ) : null}
            <Button
              variant="outline"
              onClick={() => this.setState({ error: null })}
            >
              {this.props.actionLabel ?? "重新显示"}
            </Button>
          </EmptyContent>
        </Empty>
      )
    }
    return this.props.children
  }
}
