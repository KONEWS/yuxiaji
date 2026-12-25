import { useLayoutEffect, useId, useRef, useState } from "react";
import { ActionButton } from "../tracker/ui";
import { RecoveryCodeField } from "./recovery-code-field";

type Proof = { currentPassword: string; totpCode: string };
export type RequestProof = (title: string) => Promise<Proof | null>;

export function useSensitiveDialog() {
  const [prompt, setPrompt] = useState<{ title: string; finish: (value: Proof | null) => void } | null>(null);
  const requestProof: RequestProof = (title) => new Promise((resolve) => {
    setPrompt({ title, finish(value) { setPrompt(null); resolve(value); } });
  });
  return { prompt, requestProof };
}

export function SensitiveDialog({ prompt, account }: {
  prompt: NonNullable<ReturnType<typeof useSensitiveDialog>["prompt"]>;
  account: { username: string; twoFactorEnabled: boolean; recoveryCodesRemaining?: number };
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const title = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog ref={ref} className="sensitive-dialog" aria-labelledby={title}
      onCancel={(event) => { event.preventDefault(); prompt.finish(null); }}>
      <form className="security-card" method="dialog" onSubmit={(event) => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        prompt.finish({
          currentPassword: String(values.get("currentPassword") ?? ""),
          totpCode: String(values.get("totpCode") ?? ""),
        });
      }}>
        <h2 id={title}>{prompt.title}</h2>
        <p>请验证月下集管理员身份后继续。</p>
        <input name="username" autoComplete="username" value={account.username} readOnly hidden />
        <label>
          当前密码
          <input type="password" name="currentPassword" autoComplete="current-password" required />
        </label>
        {account.twoFactorEnabled && (
          <RecoveryCodeField label="TOTP 验证码或恢复码" name="totpCode" required remaining={account.recoveryCodesRemaining} />
        )}
        <div className="security-inline-actions">
          <ActionButton variant="primary" type="submit">验证并继续</ActionButton>
          <ActionButton onClick={() => prompt.finish(null)}>取消</ActionButton>
        </div>
      </form>
    </dialog>
  );
}
