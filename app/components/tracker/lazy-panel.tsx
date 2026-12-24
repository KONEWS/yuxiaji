"use client";

import { Component, createContext, Suspense, useContext, useEffect, useState, type ComponentType, type ReactNode } from "react";
import { useDialogBehavior } from "./use-dialog-behavior";

export function PanelNotice({ failed = false, close, message, retry }: {
  failed?: boolean; close: () => void; message?: string; retry?: () => void;
}) {
  const { dialogRef } = useDialogBehavior({ close });
  return <div className="overlay" onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
    <section ref={dialogRef} tabIndex={-1} className="modal-card panel-notice" role="dialog" aria-modal="true" aria-label={message ? "收藏详情" : failed ? "窗口加载失败" : "正在打开窗口"}>
      <p role={failed ? "alert" : "status"}>{message ?? (failed ? "窗口加载失败，请检查网络后刷新页面重试。" : "正在打开…")}</p>
      {failed && retry && <button type="button" className="quiet-button" onClick={retry}>重试读取</button>}
      <button className="quiet-button" onClick={close}>关闭</button>
    </section>
  </div>;
}

const LoadingPanel = createContext<ReactNode>(null);

// A user-opened panel can mount as soon as the module resolves. Keep the
// existing loading UI and error boundary without waiting for a suspended
// tree to be revealed. The shared promise holds code only, never form data.
export function loadPanel<P extends object>(
  load: () => Promise<{ default: ComponentType<P> }>,
  placeholder?: ReactNode,
) {
  type Module = Awaited<ReturnType<typeof load>>;
  let ready: Module | undefined;
  let pending: Promise<Module> | undefined;
  function request() {
    return pending ??= load().then(
      (module) => (ready = module),
      (error) => {
        pending = undefined;
        throw error;
      },
    );
  }

  function Panel(props: P) {
    const fallback = useContext(LoadingPanel);
    const [result, setResult] = useState<Module | { error: unknown } | undefined>(() => ready);
    useEffect(() => {
      if (result) return;
      let mounted = true;
      void request().then(
        (module) => { if (mounted) setResult(module); },
        (error) => { if (mounted) setResult({ error }); },
      );
      return () => { mounted = false; };
    }, [result]);

    if (!result) return placeholder ?? fallback;
    if ("error" in result) throw result.error;
    const Content = result.default;
    return <Content {...props} />;
  }

  // Intent can arrive before a dialog opens (e.g. while refreshing a record).
  Panel.preload = () => { void request().catch(() => undefined); };
  return Panel;
}

export class LazyPanel extends Component<{
  children: ReactNode;
  close: () => void;
  fallback?: ReactNode;
  errorFallback?: ReactNode;
}, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return this.props.errorFallback ?? <PanelNotice failed close={this.props.close} />;
    const fallback = this.props.fallback ?? <PanelNotice close={this.props.close} />;
    return <LoadingPanel.Provider value={fallback}>
      <Suspense fallback={fallback}>{this.props.children}</Suspense>
    </LoadingPanel.Provider>;
  }
}
