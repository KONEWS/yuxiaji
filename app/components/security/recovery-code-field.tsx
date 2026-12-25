import { useId, type ComponentProps } from "react";

type Props = ComponentProps<"input"> & { label: string; remaining?: number };

export function RecoveryCodeField({ label, remaining, ...props }: Props) {
  const name = useId();
  const help = useId();
  return (
    <label>
      <span id={name}>{label}</span>
      <input type="password" autoComplete="one-time-code" placeholder="6 位动态口令或一次性恢复码"
        aria-labelledby={name} aria-describedby={help} {...props} />
      <span id={help}>
        恢复码一次性，验证失败也会消耗一枚；共 10 枚，用完需重新生成。
        {typeof remaining === "number" && <strong>剩余 {remaining} 枚。</strong>}
      </span>
    </label>
  );
}
