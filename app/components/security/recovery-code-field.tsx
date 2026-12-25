import { useId, type ComponentProps } from "react";

type Props = ComponentProps<"input"> & { label: string; remaining?: number; login?: boolean };

export function RecoveryCodeField({ label, remaining, login, ...props }: Props) {
  const name = useId();
  const help = useId();
  return (
    <label>
      <span id={name}>{label}</span>
      <input type="password" autoComplete="one-time-code" placeholder="6 位动态口令或一次性恢复码"
        aria-labelledby={name} aria-describedby={help} {...props} />
      <span id={help} aria-live="polite">
        恢复码每批 10 枚，每枚只能用一次。验证通过后，即使操作失败也会消耗一枚。
        {typeof remaining === "number" && <strong>剩余 {remaining} 枚。</strong>}
        {login && "若用最后一枚登录，之后重新生成恢复码或关闭两步验证仍需验证器动态口令。"}
        {!login && remaining === undefined && "若已丢失验证器，请留一枚用于重新生成恢复码或关闭两步验证。"}
        {remaining === 1 && <strong>若已丢失验证器，请先用最后一枚重新生成恢复码或关闭两步验证。</strong>}
        {remaining === 0 && "恢复码已用完，重新生成或关闭两步验证需要验证器动态口令。"}
      </span>
    </label>
  );
}
